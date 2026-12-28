// Zona Bahaya — bulk delete / reset data (TASK-9). Subpage #/danger dari Setting.
// SEMUA penghapusan lewat db.js bulkDelete()/previewBulkDelete() — view ini cuma UI + guard.
import { state } from "../store.js";
import { bulkDelete, previewBulkDelete, exportAll, updateSettings } from "../db.js";
import { fmtIDR, escapeHtml, toast, currentMonth, monthLabel, todayStr } from "../utils.js";
import { availableReportMonths } from "../report-md.js";

let mode = "month"; // "month" | "year" | "total"
let selMonth = currentMonth();
let selYear = currentMonth().slice(0, 4);
let totalSub = "c1"; // "c1" (hapus histori) | "c2" (reset total)
let keepApiKeys = true;
let ackChecked = false;
let confirmInput = "";
// Jenis data yang dihapus (mode bulan/tahun) — bisa cuma snapshot doang, buat beresin data yang
// ga konsisten tanpa ngilangin transaksinya. Mode total selalu semua.
let include = { transactions: true, budgets: true, snapshots: true };
let presetApplied = "";
// Proses hapus lagi jalan. DISIMPAN DI MODULE (bukan di DOM): tiap batch commit bikin store emit
// → app.js nge-render ulang view ini di tengah proses. Tanpa flag ini render ulang itu ngilangin
// kartu progress dan NGAKTIFIN LAGI tombol Hapus — keliatannya "tombolnya ga ngapa-ngapain", dan
// tap kedua jalanin bulkDelete() dobel (efek qty asset/hutang kebalik dua kali).
let busy = false;
let progress = { done: 0, total: 0 };

// Tanda hubung dari keyboard HP kadang bukan "-" biasa (en/em dash, minus) dan spasi bisa dobel
// — disamain dulu biar "2026-12" yang keliatannya bener ga ditolak diam-diam. Huruf besar/kecil
// TETAP harus sama.
const normConfirm = (s) => String(s ?? "").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim();

function availableYears() {
  const set = new Set([currentMonth().slice(0, 4)]);
  state.transactions.forEach((t) => set.add(t.month.slice(0, 4)));
  state.snapshots.forEach((s) => set.add((s.month || s.id).slice(0, 4)));
  return [...set].sort().reverse();
}

function requiredConfirmText() {
  if (mode === "month") return selMonth;
  if (mode === "year") return selYear;
  return totalSub === "c2" ? "RESET TOTAL" : "HAPUS SEMUA";
}

function backupStale() {
  const last = state.settings.lastBackupAt;
  if (!last) return true;
  return Date.now() - new Date(last).getTime() > 24 * 3600 * 1000;
}

const onDangerRoute = () => location.hash.startsWith("#/danger");

export function render(root) {
  // Deep link dari Setting: #/danger?mode=month|year|total (router cuma baca bagian sebelum "?").
  const preset = (location.hash.split("?")[1] || "").match(/mode=(month|year|total)/)?.[1];
  if (preset && presetApplied !== location.hash) { mode = preset; presetApplied = location.hash; confirmInput = ""; }
  const online = navigator.onLine;
  const includeMaster = mode === "total" && totalSub === "c2";
  const preview = mode === "month" ? previewBulkDelete({ mode: "month", month: selMonth, include })
    : mode === "year" ? previewBulkDelete({ mode: "year", year: selYear, include })
    : previewBulkDelete({ mode: "total" });

  const historyCount = preview.transactions + preview.budgets + preview.snapshots;
  const required = requiredConfirmText();
  const masterCounts = includeMaster
    ? `${state.accounts.length} akun, ${state.categories.length} kategori, ${state.assets.length} asset, ${state.debts.length} hutang, ${state.goals.length} goal, ${state.recurring.length} recurring`
    : null;

  // Fungsi (bukan const doang): `confirmInput` berubah tiap ketikan TANPA render ulang view (lihat
  // handler #dg-confirm di bawah), jadi syaratnya harus dihitung ulang pas dipakai.
  // Alasan tombol Hapus masih mati (null = boleh hapus). Ditampilin di bawah tombol — tombol mati
  // tanpa keterangan kebaca sebagai "tombolnya rusak".
  const blockReason = () => {
    if (busy) return "Lagi menghapus, tunggu sampai selesai.";
    if (!online) return "Butuh koneksi internet.";
    if (historyCount === 0 && !includeMaster) return "Ga ada data yang cocok di periode ini.";
    if (!ackChecked) return "Centang dulu kotak di atas.";
    if (normConfirm(confirmInput) === "") return `Ketik ${required} di kolom konfirmasi.`;
    if (normConfirm(confirmInput) !== required) return `Teks konfirmasi belum sama. Ketik persis: ${required}`;
    return null;
  };
  const canDeleteNow = () => blockReason() === null;
  const canDelete = canDeleteNow();

  root.innerHTML = `
    <div class="card" style="border-color:#6a4444; background:#201a1a">
      <div class="card-title" style="color:var(--red)">⚠️ Zona Bahaya</div>
      <div class="sub">Ga ada undo. Backup dulu.</div>
    </div>

    ${!online ? `<div class="card" style="border-color:#6a5833; background:#211d16">
      <div style="font-size:13px">📡 Butuh koneksi. Sambungin internet dulu.</div>
    </div>` : ""}

    <div class="card">
      <div class="card-title">Scope</div>
      <div class="type-toggle">
        <button data-mode="month" class="${mode === "month" ? "active" : ""}">Per Bulan</button>
        <button data-mode="year" class="${mode === "year" ? "active" : ""}">Per Tahun</button>
        <button data-mode="total" class="${mode === "total" ? "active" : ""}">Total</button>
      </div>

      ${mode === "month" ? `
        <label>Bulan</label>
        <select id="dg-month">
          ${availableReportMonths().map((m) => `<option value="${m}" ${m === selMonth ? "selected" : ""}>${monthLabel(m)}</option>`).join("")}
        </select>` : ""}

      ${mode === "year" ? `
        <label>Tahun</label>
        <select id="dg-year">
          ${availableYears().map((y) => `<option value="${y}" ${y === selYear ? "selected" : ""}>${y}</option>`).join("")}
        </select>` : ""}

      ${mode !== "total" ? `
        <div style="margin-top:10px; display:flex; gap:14px; flex-wrap:wrap">
          ${[["transactions", "Transaksi"], ["budgets", "Budget"], ["snapshots", "Snapshot"]].map(([k, l]) => `
          <label style="display:flex; align-items:center; gap:6px; text-transform:none; letter-spacing:0; font-size:13px; color:var(--text); margin:0">
            <input type="checkbox" data-include="${k}" style="width:auto" ${include[k] ? "checked" : ""} /> ${l}
          </label>`).join("")}
        </div>` : ""}

      ${mode === "total" ? `
        <div style="margin-top:10px; display:flex; flex-direction:column; gap:8px">
          <label style="display:flex; align-items:flex-start; gap:8px; text-transform:none; letter-spacing:0; font-size:13px; color:var(--text); border:1px solid var(--border); border-radius:8px; padding:10px; margin:0">
            <input type="radio" name="dg-totalsub" value="c1" style="width:auto; margin-top:3px" ${totalSub === "c1" ? "checked" : ""} />
            <span><b>Hapus Semua Histori</b><br/><span class="sub">Transaksi, budget, snapshot. Master data tetap ada.</span></span>
          </label>
          <label style="display:flex; align-items:flex-start; gap:8px; text-transform:none; letter-spacing:0; font-size:13px; color:var(--red); border:1px solid #6a4444; border-radius:8px; padding:10px; margin:0">
            <input type="radio" name="dg-totalsub" value="c2" style="width:auto; margin-top:3px" ${totalSub === "c2" ? "checked" : ""} />
            <span><b>Reset Total</b><br/><span class="sub" style="color:var(--red)">SEMUA data + master data — balik ke kondisi baru install.</span></span>
          </label>
          ${totalSub === "c2" ? `
          <label style="display:flex; align-items:center; gap:8px; text-transform:none; letter-spacing:0; font-size:12px; color:var(--muted2); margin:0">
            <input type="checkbox" id="dg-keepkeys" style="width:auto" ${keepApiKeys ? "checked" : ""} /> Pertahankan API keys
          </label>` : ""}
        </div>` : ""}
    </div>

    <div class="card">
      <div class="card-title">Preview</div>
      ${historyCount === 0 && !includeMaster ? `<div class="empty">Ga ada data di periode ini.</div>` : `
        <div class="sub" style="margin-bottom:6px">
          ${preview.transactions} transaksi · ${preview.budgets} budget · ${preview.snapshots} snapshot akan dihapus
          ${preview.dateFrom ? `<br/>Rentang tanggal: ${preview.dateFrom} s/d ${preview.dateTo}` : ""}
        </div>
        <div class="sub">Total expense: ${fmtIDR(preview.totalExpense)} · Total income: ${fmtIDR(preview.totalIncome)}</div>
        ${!includeMaster && preview.assetTxCount > 0 ? `<div class="sub" style="color:var(--yellow); margin-top:6px">⚠️ ${preview.assetTxCount} transaksi asset ikut terhapus (${preview.affectedAssetNames.join(", ")}) — qty disesuaikan, avg buy price TIDAK.</div>` : ""}
        ${masterCounts ? `<div class="sub" style="color:var(--red); margin-top:6px">+ master data ikut kehapus: ${masterCounts}</div>` : ""}
      `}
    </div>

    ${backupStale() ? `
    <div class="card" style="border-color:#6a5833; background:#211d16">
      <div style="font-size:13px; margin-bottom:8px">⚠️ ${state.settings.lastBackupAt ? "Backup terakhir >24 jam lalu" : "Belum pernah backup"}</div>
      <button id="dg-backup-now" class="btn btn-block">⬇️ Export Backup Dulu</button>
    </div>` : ""}

    <div class="card">
      <label style="display:flex; align-items:center; gap:8px; text-transform:none; letter-spacing:0; font-size:13px; color:var(--text); margin:0">
        <input type="checkbox" id="dg-ack" style="width:auto" ${ackChecked ? "checked" : ""} />
        Gue udah backup / gue paham resikonya
      </label>
      <label style="margin-top:14px">Ketik "${escapeHtml(required)}" buat konfirmasi</label>
      <input id="dg-confirm" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" value="${escapeHtml(confirmInput)}" placeholder="${escapeHtml(required)}" ${busy ? "disabled" : ""} />
      <button id="dg-delete" class="btn btn-danger btn-block" style="margin-top:14px" ${canDelete ? "" : "disabled"}>🗑️ ${busy ? "Menghapus..." : "Hapus Sekarang"}</button>
      <div id="dg-hint" class="sub" style="margin-top:8px" aria-live="polite">${escapeHtml(blockReason() || "")}</div>
    </div>

    <div id="dg-progress" class="card ${busy ? "" : "hidden"}">
      <div class="card-title">Memproses...</div>
      <div id="dg-progress-text" class="sub"></div>
      <div class="progress" style="margin-top:8px"><div id="dg-progress-bar" class="p-red" style="width:0%"></div></div>
    </div>
  `;

  // Selalu cari elemennya lagi (bukan disimpan di variabel): view bisa ke-render ulang di tengah
  // proses, elemen lama udah lepas dari halaman.
  const paintProgress = () => {
    const { done, total } = progress;
    const text = root.querySelector("#dg-progress-text");
    const bar = root.querySelector("#dg-progress-bar");
    if (text) text.textContent = total > 0 ? `Menghapus ${done}/${total}...` : "Menghapus...";
    if (bar) bar.style.width = total > 0 ? `${Math.round((done / total) * 100)}%` : "0%";
  };
  if (busy) paintProgress();

  root.querySelectorAll("[data-mode]").forEach((b) => {
    b.onclick = () => { mode = b.dataset.mode; confirmInput = ""; render(root); };
  });
  root.querySelector("#dg-month")?.addEventListener("change", (e) => { selMonth = e.target.value; confirmInput = ""; render(root); });
  root.querySelector("#dg-year")?.addEventListener("change", (e) => { selYear = e.target.value; confirmInput = ""; render(root); });
  root.querySelectorAll('[name="dg-totalsub"]').forEach((r) => {
    r.onchange = () => { totalSub = r.value; confirmInput = ""; render(root); };
  });
  root.querySelector("#dg-keepkeys")?.addEventListener("change", (e) => { keepApiKeys = e.target.checked; });
  root.querySelectorAll("[data-include]").forEach((c) => {
    c.onchange = () => { include = { ...include, [c.dataset.include]: c.checked }; confirmInput = ""; render(root); };
  });
  root.querySelector("#dg-ack")?.addEventListener("change", (e) => { ackChecked = e.target.checked; render(root); });
  // SENGAJA ga render(root) di sini — nulis ulang innerHTML ngeganti elemen input-nya, fokus
  // (dan keyboard di HP) hilang tiap satu karakter. Cukup update status tombol Hapus.
  root.querySelector("#dg-confirm")?.addEventListener("input", (e) => {
    confirmInput = e.target.value;
    const btn = root.querySelector("#dg-delete");
    if (btn) btn.disabled = !canDeleteNow();
    const hint = root.querySelector("#dg-hint");
    if (hint) hint.textContent = blockReason() || "";
  });

  root.querySelector("#dg-backup-now")?.addEventListener("click", async () => {
    toast("Menyiapkan backup...");
    try {
      const data = await exportAll();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `fintrack-backup-${todayStr()}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      await updateSettings({ lastBackupAt: new Date().toISOString() });
      toast("Backup ter-download ✓");
    } catch (e) { console.error(e); toast("Gagal export"); }
  });

  root.querySelector("#dg-delete")?.addEventListener("click", async () => {
    if (busy || !canDeleteNow()) return;
    busy = true;
    progress = { done: 0, total: 0 };
    render(root); // tombol + input dikunci, kartu progress muncul (dan tetap ada walau ke-render ulang)

    // Jaga-jaga user nutup/refresh tab pas proses jalan (hashchange di app.js ga ke-block —
    // JS-nya tetep lanjut jalan di background walau pindah halaman, cuma progress UI-nya ga
    // keliatan lagi; yang beneran bahaya itu nutup TAB di tengah jalan, itu yang dicegah ini).
    const beforeUnload = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", beforeUnload);

    try {
      const { deleted } = await bulkDelete({
        mode,
        month: mode === "month" ? selMonth : undefined,
        year: mode === "year" ? selYear : undefined,
        include: mode === "total" ? undefined : include,
        includeMaster,
        keepApiKeys,
        onProgress: (done, total) => { progress = { done, total }; paintProgress(); },
      });
      toast(`Terhapus: ${deleted.transactions} transaksi · ${deleted.budgets} budget · ${deleted.snapshots} snapshot`, 4000);
      mode = "month"; selMonth = currentMonth(); confirmInput = ""; ackChecked = false;
      busy = false;
      // Cuma pindah kalau user masih di halaman ini (bisa aja udah pindah route pas proses jalan).
      if (onDangerRoute()) location.hash = "#/settings";
    } catch (e) {
      console.error(e);
      toast("Gagal menghapus: " + (e.message || "unknown error"));
      busy = false;
      if (onDangerRoute()) render(root); // JANGAN render ke #view kalau user udah di halaman lain
    } finally {
      busy = false;
      window.removeEventListener("beforeunload", beforeUnload);
    }
  });
}

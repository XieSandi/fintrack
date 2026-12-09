import { state, accountBalances, activeAccounts, isCreditAccount, creditUsed, creditRemaining } from "../store.js";
import { add, patch, remove, upsertSnapshot, saveOrder } from "../db.js";
import {
  fmtNum, fmtMoney, blurNum, escapeHtml, toast, openSheet, closeSheet, sheetHead, confirmDialog,
  attachThousands, attachMoneyInput, parseMoney, fmtMoneyInput, parseAmount, todayStr, monthOf, nowTimeStr, DEFAULT_TX_TIME, copyText, makeSortable,
  currentMonth, fmtMoneyPlain,
} from "../utils.js";

export const ACCT_TYPES = { bank: "Bank", ewallet: "E-Wallet", cash: "Cash", rdn: "RDN Sekuritas", broker: "Broker (Bibit/Pluang)", credit: "Kartu Kredit" };
const COLORS = ["#8bacd0", "#8fbe9f", "#d9bc7f", "#d99494", "#b09ac9", "#d3a17f", "#7fbfba"];

// Baris "nomor rekening/kartu" + tombol copy. SATU helper dipakai row akun biasa DAN row kartu
// kredit biar dua tampilan itu ga divergen. Nomornya ikut blur mode (`blurNum()`) — sama
// sensitifnya kayak nominal kalau layar keliatan orang lain — TAPI yang di-copy SELALU nilai
// aslinya (diambil dari data, bukan dari teks DOM yang lagi ke-mask).
// PENTING: nomor ini SENGAJA cuma hidup di dokumen `accounts` + tampilan ini. JANGAN ikutkan ke
// `breakdown.accounts` snapshot (db.js) atau `buildPosition()` (report-md.js) — laporan .md
// dibikin buat di-paste ke chat AI, nomor rekening ga boleh ikut ke situ.
function acctNumberRow(a) {
  const num = String(a.accountNumber || "").trim();
  if (!num) return null;
  const wrap = document.createElement("div");
  wrap.className = "acct-num";
  wrap.innerHTML = `
    <span class="acct-num-val">${blurNum(escapeHtml(num))}</span>
    <button class="btn btn-sm" data-copy-num aria-label="Salin nomor">📋</button>`;
  wrap.querySelector("[data-copy-num]").onclick = (e) => {
    e.stopPropagation(); // row akun biasa itu clickable (buka sheet edit) — jangan ikut ke-trigger
    copyText(num, "Nomor disalin ✓");
  };
  return wrap;
}

export function render(root) {
  const accounts = state.accounts;
  root.innerHTML = `
    <div class="card">
      <div class="card-title">Akun / Kantong Uang</div>
      <div id="acct-list">
        ${accounts.length === 0 ? `<div class="empty">Belum ada akun.</div>` : ""}
      </div>
    </div>
    <button id="btn-add-acct" class="btn btn-primary btn-block">＋ Tambah Akun</button>
  `;

  const list = root.querySelector("#acct-list");
  const bal = accountBalances();
  accounts.forEach((a) => {
    if (isCreditAccount(a)) {
      const row = creditAcctRow(a, bal);
      row.dataset.id = a.id;
      list.appendChild(row);
      return;
    }
    const div = document.createElement("div");
    div.className = "list-item";
    div.dataset.id = a.id;
    div.innerHTML = `
      <span class="drag-handle" data-drag-handle aria-label="Geser urutan">⠿</span>
      <span style="width:10px;height:10px;border-radius:50%;background:${a.color || "#8bacd0"};flex-shrink:0"></span>
      <div style="flex:1; min-width:0">
        <div style="font-size:13px;font-weight:600">${escapeHtml(a.name)} ${a.isArchived ? '<span class="badge badge-yellow">arsip</span>' : ""}</div>
        <div class="set-sub">${ACCT_TYPES[a.type] || a.type} · ${a.currency} · saldo awal ${blurNum(fmtNum(a.initialBalance || 0))}</div>
        <div data-num-slot></div>
      </div>
      <span style="color:var(--muted)">›</span>`;
    div.onclick = () => openAcctSheet(a);
    const numRow = acctNumberRow(a);
    if (numRow) div.querySelector("[data-num-slot]").replaceWith(numRow);
    list.appendChild(div);
  });

  // Urutan manual: drag dari handle ⠿, disimpan sebagai `sortOrder` (db.js saveOrder) — semua
  // tampilan akun (Home, dropdown) ngikut lewat sort di store.js.
  makeSortable(list, { onReorder: (ids) => saveOrder("accounts", ids) });

  root.querySelector("#btn-add-acct").onclick = () => openAcctSheet(null);
}

// Kartu kredit TIDAK ditampilin sebagai saldo positif/negatif biasa (bisa disangka "punya uang"
// padahal itu limit/utang) — selalu "Terpakai / Limit / Sisa" + progress bar, pola sama budget
// (`pct >= 100 ? p-red : pct >= 90 ? p-yellow : p-green`, lihat budget.js). Tombol eksplisit
// (Bayar Tagihan / Edit) dipola sama goal-item (goals.js), bukan whole-row click ke edit.
function creditAcctRow(a, bal) {
  const used = creditUsed(a, bal);
  const limit = Number(a.creditLimit) || 0;
  const remaining = creditRemaining(a, bal); // null = tanpa limit
  const pct = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
  const cls = pct >= 100 ? "p-red" : pct >= 90 ? "p-yellow" : "p-green";
  const div = document.createElement("div");
  div.className = "budget-item";
  div.innerHTML = `
    <div class="budget-top">
      <span class="budget-name" style="color:${a.color || "#8bacd0"}"><span class="drag-handle" data-drag-handle aria-label="Geser urutan">⠿</span>💳 ${escapeHtml(a.name)} ${a.isArchived ? '<span class="badge badge-yellow">arsip</span>' : ""}</span>
      <span class="budget-nums">${limit > 0 ? `${pct.toFixed(0)}%` : ""}</span>
    </div>
    ${limit > 0 ? `<div class="progress"><div class="${cls}" style="width:${pct}%"></div></div>` : ""}
    <div class="sub" style="margin-top:4px">
      Terpakai ${fmtMoney(used, a.currency)}${limit > 0
        ? ` / Limit ${fmtMoney(limit, a.currency)} · sisa ${fmtMoney(Math.max(0, remaining), a.currency)}`
        : " (tanpa limit)"}
    </div>
    <div data-num-slot></div>
    <div style="margin-top:8px; display:flex; gap:8px;">
      <button class="btn btn-sm" data-pay style="flex:1">💳 Bayar Tagihan</button>
      <button class="btn btn-sm" data-edit style="flex:1">✎ Edit</button>
    </div>`;
  div.querySelector("[data-pay]").onclick = () => openPayCreditSheet(a);
  div.querySelector("[data-edit]").onclick = () => openAcctSheet(a);
  const numRow = acctNumberRow(a);
  if (numRow) div.querySelector("[data-num-slot]").replaceWith(numRow);
  return div;
}

export function openAcctSheet(existing) {
  const a = existing || { name: "", type: "bank", currency: "IDR", initialBalance: "", creditLimit: "", accountNumber: "", color: COLORS[state.accounts.length % COLORS.length], isArchived: false };
  const el = openSheet(`
    ${sheetHead(existing ? "Edit Akun" : "Tambah Akun")}
    <label>Nama</label>
    <input id="ac-name" placeholder="cth: BCA" value="${escapeHtml(a.name)}" />
    <label id="ac-num-label">No. Rekening (opsional)</label>
    <input id="ac-num" type="text" inputmode="numeric" autocomplete="off" placeholder="kosongin kalau ga perlu" value="${escapeHtml(a.accountNumber || "")}" />
    <div class="row">
      <div><label>Tipe</label>
        <select id="ac-type">${Object.entries(ACCT_TYPES).map(([k, v]) => `<option value="${k}" ${k === a.type ? "selected" : ""}>${v}</option>`).join("")}</select>
      </div>
      <div><label>Currency</label>
        <select id="ac-cur">
          <option value="IDR" ${a.currency === "IDR" ? "selected" : ""}>IDR</option>
          <option value="USD" ${a.currency === "USD" ? "selected" : ""}>USD</option>
        </select>
      </div>
    </div>
    <label id="ac-init-label">Saldo awal</label>
    <input id="ac-init" inputmode="decimal" value="${a.initialBalance !== "" ? a.initialBalance : ""}" placeholder="0" />
    <div class="row hidden" id="ac-credit-wrap">
      <div><label>Limit Kartu (Rp)</label>
        <input id="ac-limit" inputmode="numeric" placeholder="0 = tanpa limit" value="${a.creditLimit ? fmtNum(a.creditLimit) : ""}" />
      </div>
    </div>
    <label>Warna</label>
    <div style="display:flex; gap:8px; margin-top:4px">
      ${COLORS.map((c) => `<span class="color-dot" data-color="${c}" style="width:26px;height:26px;border-radius:50%;background:${c};cursor:pointer;border:2px solid ${c === a.color ? "#fff" : "transparent"}"></span>`).join("")}
    </div>
    ${existing ? `<label style="margin-top:14px"><input type="checkbox" id="ac-arch" style="width:auto" ${a.isArchived ? "checked" : ""}/> Arsipkan akun</label>` : ""}
    ${existing ? `<button id="ac-reconcile" class="btn btn-block" style="margin-top:14px">⚖️ Sesuaikan Saldo</button>` : ""}
    <div style="margin-top:18px; display:flex; gap:8px;">
      ${existing ? `<button id="ac-delete" class="btn btn-danger">Hapus</button>` : ""}
      <button id="ac-save" class="btn btn-primary" style="flex:1">Simpan</button>
    </div>
  `);

  const typeSel = el.querySelector("#ac-type");
  const syncType = () => {
    const isCredit = typeSel.value === "credit";
    el.querySelector("#ac-credit-wrap").classList.toggle("hidden", !isCredit);
    el.querySelector("#ac-init-label").textContent = isCredit ? "Saldo awal (minus = utang terpakai)" : "Saldo awal (boleh minus)";
    el.querySelector("#ac-num-label").textContent = isCredit ? "No. Kartu (opsional)" : "No. Rekening (opsional)";
  };
  typeSel.onchange = syncType;
  syncType();
  attachThousands(el.querySelector("#ac-limit"));

  let color = a.color;
  el.querySelectorAll(".color-dot").forEach((dot) => {
    dot.onclick = () => {
      color = dot.dataset.color;
      el.querySelectorAll(".color-dot").forEach((d) => (d.style.border = "2px solid transparent"));
      dot.style.border = "2px solid #fff";
    };
  });
  el.querySelector("[data-close]").onclick = closeSheet;

  el.querySelector("#ac-save").onclick = async () => {
    const isCredit = typeSel.value === "credit";
    const data = {
      name: el.querySelector("#ac-name").value.trim(),
      type: typeSel.value,
      currency: el.querySelector("#ac-cur").value,
      initialBalance: parseFloat(String(el.querySelector("#ac-init").value).replace(/\./g, "").replace(",", ".")) || 0,
      creditLimit: isCredit ? (parseAmount(el.querySelector("#ac-limit").value) || 0) : 0,
      // Disimpan apa adanya (string) — bisa ada spasi/strip, dan angka depan 0 ga boleh ilang,
      // jadi JANGAN di-Number()-in atau di-parseAmount().
      accountNumber: el.querySelector("#ac-num").value.trim(),
      color,
      isArchived: existing ? el.querySelector("#ac-arch").checked : false,
    };
    if (!data.name) return toast("Isi nama akun");
    closeSheet();
    if (existing) await patch("accounts", existing.id, data);
    else await add("accounts", data);
    toast("Akun disimpan ✓");
  };

  if (existing) {
    el.querySelector("#ac-delete").onclick = async () => {
      const used = state.transactions.some((t) => t.accountId === existing.id || t.toAccountId === existing.id);
      if (used) return toast("Akun punya transaksi — arsipkan aja, jangan dihapus");
      if (state.recurring.some((r) => r.accountId === existing.id || r.toAccountId === existing.id)) return toast("Akun dipakai recurring — ganti dulu di sana");
      if (state.debts.some((d) => d.creditAccountId === existing.id)) return toast("Akun masih di-link ke cicilan kartu");
      if (state.assets.some((a) => a.couponAccountId === existing.id || a.maturityAccountId === existing.id)) return toast("Akun dipakai bond (kupon/jatuh tempo) — ganti dulu di sana");
      if (!confirmDialog("Hapus akun ini?")) return;
      closeSheet();
      await remove("accounts", existing.id);
      toast("Dihapus");
    };
    el.querySelector("#ac-reconcile").onclick = () => openReconcileSheet(existing);
  }
}

// ================= Reconcile saldo =================
// Saldo akun TIDAK PERNAH di-overwrite — penyesuaian dicatat sebagai 1 transaksi
// adjustment (expense/income) sebesar selisihnya, biar ada audit trail di History
// dan tetap konsisten sama accountBalances() yang selalu dihitung dari jurnal.
//
// Angka MINUS BOLEH (rekening overdraft, dll) — dulu ga bisa karena `attachThousands()` nge-strip
// tanda minus diam-diam (sekarang opsi `allowNegative`), plus keyboard numerik HP sering ga punya
// tombol "-" → ada tombol ± eksplisit di samping input. Akun KARTU KREDIT beda presentasi (pola
// sama semua tampilan CC lain di app: "Terpakai", bukan saldo signed): input-nya = TAGIHAN
// TERPAKAI aktual (angka positif = utang), internal-nya dibalik jadi saldo negatif; minus di sini
// artinya kelebihan bayar (saldo kartu plus).
function openReconcileSheet(account) {
  const recorded = accountBalances()[account.id] || 0;
  const isUSD = account.currency === "USD";
  const isCredit = isCreditAccount(account);
  const recordedLabel = isCredit
    ? (recorded <= 0
      ? `terpakai <b>${fmtMoney(-recorded, account.currency)}</b>`
      : `saldo plus <b>${fmtMoney(recorded, account.currency)}</b> (kelebihan bayar)`)
    : `saldo tercatat: <b>${fmtMoney(recorded, account.currency)}</b>`;

  const el = openSheet(`
    ${sheetHead(`Sesuaikan Saldo`)}
    <div class="sub" style="margin-bottom:10px">${escapeHtml(account.name)} · ${recordedLabel}</div>
    <label>${isCredit ? "Tagihan terpakai aktual (minus = kelebihan bayar)" : "Saldo aktual sekarang (boleh minus)"}</label>
    <div style="display:flex; gap:8px; align-items:center">
      <input id="rc-actual" class="amount-input" inputmode="decimal" placeholder="0" autocomplete="off" style="flex:1" />
      <button id="rc-sign" class="btn" type="button" aria-label="Balik tanda" style="flex:0 0 auto">±</button>
    </div>
    <div id="rc-diff" class="sub" style="margin-top:6px; min-height:14px"></div>
    <div class="row">
      <div><label>Tanggal</label><input id="rc-date" type="date" value="${todayStr()}" /></div>
      <div><label>Jam</label><input id="rc-time" type="time" value="${nowTimeStr()}" /></div>
    </div>
    <label>Catatan (opsional)</label>
    <input id="rc-note" type="text" value="Reconcile saldo" />
    <button id="rc-save" class="btn btn-primary btn-block" style="margin-top:18px">Simpan Penyesuaian</button>
  `);

  const actualInput = el.querySelector("#rc-actual");
  if (!isUSD) attachThousands(actualInput, { allowNegative: true });
  setTimeout(() => actualInput.focus(), 250);

  // Tombol ± = toggle tanda minus di depan input (keyboard numerik HP sering ga punya "-").
  el.querySelector("#rc-sign").onclick = () => {
    const v = actualInput.value.trim();
    actualInput.value = v.startsWith("-") ? v.slice(1) : (v ? `-${v}` : "-");
    actualInput.dispatchEvent(new Event("input"));
    actualInput.focus();
  };

  // Nilai yang diketik user (signed). Buat CC dibalik: "terpakai 500rb" = saldo -500rb.
  const parseTyped = () => (isUSD
    ? parseFloat(String(actualInput.value).replace(",", ".")) || 0
    : parseAmount(actualInput.value));
  const parseActual = () => (isCredit ? -parseTyped() : parseTyped());

  const diffEl = el.querySelector("#rc-diff");
  const updateDiff = () => {
    if (!actualInput.value || actualInput.value === "-") { diffEl.textContent = ""; return; }
    const diff = parseActual() - recorded;
    if (diff === 0) {
      diffEl.textContent = "Saldo udah sesuai ✓";
      diffEl.style.color = "var(--muted)";
    } else if (diff < 0) {
      diffEl.innerHTML = `− ${fmtMoney(Math.abs(diff), account.currency)} → dicatat sebagai expense Penyesuaian`;
      diffEl.style.color = "var(--red)";
    } else {
      diffEl.innerHTML = `+ ${fmtMoney(diff, account.currency)} → dicatat sebagai income Penyesuaian`;
      diffEl.style.color = "var(--green)";
    }
  };
  actualInput.addEventListener("input", updateDiff);

  el.querySelector("[data-close]").onclick = closeSheet;

  el.querySelector("#rc-save").onclick = async () => {
    if (!actualInput.value || actualInput.value === "-") return toast(isCredit ? "Isi tagihan terpakai aktual dulu" : "Isi saldo aktual dulu");
    const date = el.querySelector("#rc-date").value;
    const time = el.querySelector("#rc-time").value || DEFAULT_TX_TIME;
    if (!date) return toast("Tanggal belum diisi");
    const note = el.querySelector("#rc-note").value.trim() || "Reconcile saldo";
    const diff = parseActual() - recorded;

    if (diff === 0) {
      closeSheet();
      return toast("Saldo udah sesuai ✓");
    }

    closeSheet();
    await add("transactions", {
      type: diff < 0 ? "expense" : "income",
      amount: Math.abs(diff),
      date, time, month: monthOf(date),
      accountId: account.id,
      categoryId: diff < 0 ? "cat_adjust_out" : "cat_adjust_in",
      note,
    });
    await upsertSnapshot();
    toast(`Saldo disesuaikan ✓ (${diff < 0 ? "−" : "+"}${fmtMoney(Math.abs(diff), account.currency).replace(/<[^>]+>/g, "")})`);
  };
}

// ================= Bayar Tagihan CC (shortcut) =================
// Transfer BIASA (accountId = sumber/cash, toAccountId = kartu) — pola SAMA persis kayak transfer
// akun-ke-akun generik (bukan jalur khusus kayak topup goal/beli asset), cuma sheet-nya pre-filled
// biar cepet. type:"transfer" otomatis TIDAK masuk monthSummary().expense (lihat calc.js).
// Sumber dibatasi akun SE-CURRENCY sama kartunya — sheet ini ga punya field kurs/`toAmount` kayak
// tx-sheet.js, jadi transfer lintas mata uang di sini bakal ngredit kartu angka mentah. Kalau
// butuh bayar CC USD dari rekening IDR, pakai Transfer biasa (FAB) yang punya field kurs.
function openPayCreditSheet(ccAccount) {
  const sources = activeAccounts().filter((a) => a.id !== ccAccount.id && !isCreditAccount(a) && a.currency === ccAccount.currency);
  if (sources.length === 0) {
    toast(`Belum ada akun cash ${ccAccount.currency} buat sumber bayar — atau pakai Transfer biasa (ada field kurs)`);
    return;
  }
  const bal = accountBalances();
  const used = creditUsed(ccAccount, bal);
  // Cicilan kartu kredit yang nempel di kartu ini (debt ber-`creditAccountId`, lihat wealth.js
  // openNewDebtSheet jenis "Cicilan kartu"). Tagihan bulanan kartu UDAH termasuk porsi cicilan,
  // jadi pas bayar tagihan, cicilan yang dicentang dicatat sebagai pembayaran cicilan (transfer
  // ber-debtId → outstanding & sisa bulan turun), sisanya transfer tagihan biasa. Default
  // dicentang kalau bulan ini belum ada pembayaran buat cicilan itu.
  const month = currentMonth();
  const ccDebts = state.debts.filter((d) => d.creditAccountId === ccAccount.id && d.isArchived !== true && (Number(d.totalOutstanding) || 0) > 0);
  const paidThisMonth = (d) => state.transactions.some((t) => t.debtId === d.id && t.type === "transfer" && t.debtDir !== "borrow" && t.month === month);

  const el = openSheet(`
    ${sheetHead(`Bayar Tagihan: ${escapeHtml(ccAccount.name)}`)}
    <input id="pc-amount" class="amount-input" inputmode="numeric" placeholder="0"
      value="${used > 0 ? fmtMoneyInput(used, ccAccount.currency) : ""}" autocomplete="off" />
    <div class="sub" style="margin-top:4px">Tagihan terpakai sekarang: <b>${fmtMoney(used, ccAccount.currency)}</b></div>
    ${ccDebts.length > 0 ? `
    <label style="margin-top:12px">Cicilan ikut terbayar</label>
    <div id="pc-inst" style="display:flex; flex-direction:column; gap:6px">
      ${ccDebts.map((d) => {
        const paid = paidThisMonth(d);
        const inst = Math.min(Number(d.monthlyInstalment) || 0, Number(d.totalOutstanding) || 0);
        return `
        <div style="display:flex; align-items:center; gap:8px" data-inst-row="${d.id}">
          <input type="checkbox" data-inst-check="${d.id}" style="width:auto" ${paid ? "" : "checked"} />
          <span style="flex:1; font-size:13px">${escapeHtml(d.name)}${paid ? ' <span class="badge badge-green">udah bulan ini</span>' : ""}<div class="sub" style="margin-top:0">sisa ${fmtMoney(d.totalOutstanding, ccAccount.currency)} · ${d.remainingMonths ?? "?"} bln</div></span>
          <input data-inst-amount="${d.id}" inputmode="numeric" autocomplete="off" value="${inst > 0 ? fmtMoneyInput(inst, ccAccount.currency) : ""}" style="width:120px; margin:0" />
        </div>`;
      }).join("")}
    </div>
    <div id="pc-inst-hint" class="sub"></div>` : ""}
    <label>Dari Akun</label>
    <select id="pc-account">
      ${sources.map((a) => `<option value="${a.id}">${escapeHtml(a.name)} (${a.currency})</option>`).join("")}
    </select>
    <div class="row">
      <div><label>Tanggal</label><input id="pc-date" type="date" value="${todayStr()}" /></div>
      <div><label>Jam</label><input id="pc-time" type="time" value="${nowTimeStr()}" /></div>
    </div>
    <div style="margin-top:18px; display:flex; gap:8px;">
      <button id="pc-save" class="btn btn-primary" style="flex:1">Simpan</button>
    </div>
  `);

  const amountInput = el.querySelector("#pc-amount");
  // Sumber dibatasi se-currency sama kartunya, jadi format nominal cukup ngikut currency kartu.
  const pcCur = () => ccAccount.currency;
  attachMoneyInput(amountInput, pcCur);
  setTimeout(() => amountInput.focus(), 250);
  el.querySelector("[data-close]").onclick = closeSheet;

  // Cicilan yang dicentang + nominalnya (dibatasi outstanding masing-masing).
  const checkedInstalments = () => ccDebts
    .filter((d) => el.querySelector(`[data-inst-check="${d.id}"]`)?.checked)
    .map((d) => ({ debt: d, amount: Math.min(parseMoney(el.querySelector(`[data-inst-amount="${d.id}"]`)?.value, pcCur()), Number(d.totalOutstanding) || 0) }))
    .filter((x) => x.amount > 0);
  const instHint = el.querySelector("#pc-inst-hint");
  const updateInstHint = () => {
    if (!instHint) return;
    const sumInst = checkedInstalments().reduce((s, x) => s + x.amount, 0);
    const total = parseMoney(amountInput.value, pcCur());
    instHint.innerHTML = sumInst > 0
      ? `cicilan ${blurNum(fmtMoneyPlain(sumInst, ccAccount.currency))} + tagihan lain ${blurNum(fmtMoneyPlain(Math.max(0, total - sumInst), ccAccount.currency))}${sumInst > total + 0.5 ? ' · <span style="color:var(--red)">melebihi nominal bayar</span>' : ""}`
      : "";
  };
  el.querySelectorAll("[data-inst-amount]").forEach((inp) => { attachMoneyInput(inp, pcCur); inp.addEventListener("input", updateInstHint); });
  el.querySelectorAll("[data-inst-check]").forEach((c) => c.addEventListener("change", updateInstHint));
  amountInput.addEventListener("input", updateInstHint);
  updateInstHint();

  el.querySelector("#pc-save").onclick = async () => {
    const amount = parseMoney(amountInput.value, pcCur());
    const accountId = el.querySelector("#pc-account").value;
    const date = el.querySelector("#pc-date").value;
    const time = el.querySelector("#pc-time").value || DEFAULT_TX_TIME;
    if (!amount || amount <= 0) return toast("Isi nominal bayarnya dulu");
    if (!date) return toast("Tanggal belum diisi");
    const instalments = checkedInstalments();
    const sumInst = instalments.reduce((s, x) => s + x.amount, 0);
    if (sumInst > amount + 0.5) return toast("Total cicilan melebihi nominal bayar");

    // Overpay TETAP boleh (saldo kartu jadi plus) — warning non-blocking, bukan blokir keras.
    const overpay = amount > used + 0.5;
    const remainder = amount - sumInst;

    closeSheet();
    // Dipecah: satu transfer per cicilan (ber-debtId → hook nurunin outstanding & sisa bulan)
    // + satu transfer sisa tagihan tanpa debtId. Semuanya cash → kartu, saldo kartu naik total
    // `amount` persis kayak sebelumnya.
    for (const { debt, amount: instAmt } of instalments) {
      await add("transactions", {
        type: "transfer", amount: instAmt, date, time, month: monthOf(date),
        accountId, toAccountId: ccAccount.id, categoryId: null, debtId: debt.id,
        note: `Cicilan ${debt.name}`,
      });
    }
    if (remainder > 0.5) {
      await add("transactions", {
        type: "transfer", amount: remainder, date, time, month: monthOf(date),
        accountId, toAccountId: ccAccount.id,
        categoryId: null, note: `Bayar Tagihan: ${ccAccount.name}`,
      });
    }
    const instMsg = instalments.length > 0 ? ` · ${instalments.length} cicilan ikut tercatat` : "";
    toast(overpay ? `Tersimpan ✓ — bayar lebih dari tagihan, saldo kartu jadi plus${instMsg}` : `Tagihan dibayar ✓${instMsg}`, instalments.length > 0 ? 3500 : 2200);
  };
}

// Bottom sheet tambah / edit transaksi — quick add flow.
import { state, accountBalances, acctById, isCreditAccount, creditUsed, effectiveRate, activeDebts } from "./store.js";
import { add, patch, remove, getAttachment } from "./db.js";
import {
  openSheet, closeSheet, sheetHead, toast, escapeHtml,
  parseAmount, attachMoneyInput, parseMoney, fmtMoneyInput, todayStr, nowTimeStr, DEFAULT_TX_TIME, monthOf, confirmDialog, fmtNum, fmtMoneyPlain,
} from "./utils.js";

const LAST_KEY = "fintrack_last_input"; // {accountId, categoryId}

export function openTxSheet(existing = null) {
  // Akun arsip milik transaksi yang lagi diedit TETAP masuk dropdown — kalau ngga, browser milih
  // opsi pertama dan Simpan diam-diam mindahin transaksinya ke akun lain.
  const accounts = state.accounts.filter((a) => !a.isArchived || a.id === existing?.accountId || a.id === existing?.toAccountId);
  if (accounts.length === 0) {
    toast("Buat akun dulu di Settings ⚙️");
    location.hash = "#/settings";
    return;
  }

  const last = JSON.parse(localStorage.getItem(LAST_KEY) || "{}");
  const tx = existing || {
    type: "expense",
    amount: "",
    date: todayStr(),
    accountId: last.accountId || accounts[0].id,
    toAccountId: accounts[1]?.id || accounts[0].id,
    categoryId: last.categoryId || "",
    debtId: "",
    note: "",
  };
  let type = tx.type;
  let categoryId = tx.categoryId;
  // Transaksi baru default jam SEKARANG (bisa diubah). Transaksi lama yang belum punya field
  // `time` (data pra-fitur ini) default 00:01 — BUKAN "sekarang" — biar entry lama ga
  // nyerobot ke atas transaksi baru hari itu pas di-sort (lihat calc.js compareTxDateTime()).
  const timeValue = existing ? (existing.time || DEFAULT_TX_TIME) : nowTimeStr();

  // Biaya tambahan (admin transfer, parkir, dll) = transaksi expense TERPISAH ber-`feeOfTxId`,
  // BUKAN field di transaksi ini (lihat CLAUDE.md bullet `transactions`). Sheet ini cuma
  // nyediain input-nya; yang nulis dua-duanya save handler di bawah.
  // Transaksi yang DIRINYA SENDIRI biaya (`feeOfTxId` keisi) GA BOLEH punya biaya lagi —
  // hindari nesting yang bikin cascade delete & tampilan History membingungkan.
  const isFeeTx = !!existing?.feeOfTxId;
  const existingFee = existing ? state.transactions.find((t) => t.feeOfTxId === existing.id) : null;
  const expenseCats = state.categories.filter((c) => c.type === "expense");
  // Dropdown "Potong hutang?": hutang arsip disembunyiin (kecuali yang lagi dipakai transaksi ini).
  // Cicilan kartu kredit (creditAccountId) juga disembunyiin — bayarnya lewat sheet Bayar Cicilan
  // (transfer ke kartu), bukan expense; kalau lewat sini outstanding turun tapi saldo kartu ga.
  const debtOptions = state.debts.filter((d) => (d.isArchived !== true && !d.creditAccountId) || d.id === existing?.debtId);
  const feeCatDefault = existingFee?.categoryId || (expenseCats.find((c) => c.id === "cat_fee") ? "cat_fee" : expenseCats[0]?.id || "");

  const el = openSheet(`
    ${sheetHead(existing ? "Edit Transaksi" : "Tambah Transaksi")}
    <input id="tx-amount" class="amount-input" inputmode="numeric" placeholder="0"
      value="${fmtMoneyInput(tx.amount, acctById(tx.accountId)?.currency)}" autocomplete="off" />

    <div class="type-toggle">
      <button data-type="expense" class="t-expense">Expense</button>
      <button data-type="income" class="t-income">Income</button>
      <button data-type="transfer" class="t-transfer">Transfer</button>
    </div>

    <div id="cat-section">
      <label>Kategori</label>
      <div id="cat-grid" class="cat-grid"></div>
    </div>

    <div id="acct-section">
      <label id="acct-label">Akun</label>
      <select id="tx-account">
        ${accounts.map((a) => `<option value="${a.id}" ${a.id === tx.accountId ? "selected" : ""}>${escapeHtml(a.name)} (${a.currency})${a.isArchived ? " · arsip" : ""}</option>`).join("")}
      </select>
      <div id="to-acct-wrap" class="hidden">
        <label>Ke Akun</label>
        <select id="tx-to-account">
          ${accounts.map((a) => `<option value="${a.id}" ${a.id === tx.toAccountId ? "selected" : ""}>${escapeHtml(a.name)} (${a.currency})${a.isArchived ? " · arsip" : ""}</option>`).join("")}
        </select>
        <div id="fx-wrap" class="hidden">
          <div class="row">
            <div><label>Kurs (1 USD = Rp)</label><input id="tx-fx-rate" inputmode="decimal" autocomplete="off" placeholder="0" /></div>
            <div><label id="tx-to-amount-label">Diterima</label><input id="tx-to-amount" inputmode="decimal" autocomplete="off" placeholder="0" /></div>
          </div>
          <div id="fx-hint" class="sub"></div>
        </div>
      </div>
    </div>

    ${debtOptions.length > 0 ? `
    <div id="debt-section" class="hidden">
      <label>Potong hutang? (opsional)</label>
      <select id="tx-debt">
        <option value="">— Ga terkait hutang —</option>
        ${debtOptions.map((d) => `<option value="${d.id}" ${d.id === (tx.debtId || "") ? "selected" : ""}>${escapeHtml(d.name)}</option>`).join("")}
      </select>
    </div>` : ""}

    <div class="row">
      <div>
        <label>Tanggal</label>
        <input id="tx-date" type="date" value="${tx.date}" />
      </div>
      <div>
        <label>Jam</label>
        <input id="tx-time" type="time" value="${timeValue}" />
      </div>
    </div>
    <label>Catatan (opsional)</label>
    <input id="tx-note" type="text" placeholder="cth: makan siang" value="${escapeHtml(tx.note || "")}" />
    ${existing?.linkUrl ? `<div class="sub" style="margin-top:8px"><a href="${escapeHtml(existing.linkUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--blue); word-break:break-all">🔗 ${escapeHtml(existing.linkUrl.replace(/^https?:\/\//, ""))}</a></div>` : ""}
    ${existing?.attachmentId ? `<div id="tx-photo-wrap" class="sub" style="margin-top:8px">⏳ memuat foto...</div>` : ""}

    ${isFeeTx ? "" : `
    <div id="fee-section" class="hidden">
      <label style="display:flex; align-items:center; gap:8px; margin-top:16px; font-size:12px; text-transform:none; letter-spacing:0; color:var(--muted2)">
        <input type="checkbox" id="tx-fee-on" style="width:auto" ${existingFee ? "checked" : ""}/>
        🧾 Ada biaya tambahan (admin, parkir, dll)
      </label>
      <div id="fee-fields" class="${existingFee ? "" : "hidden"}">
        <div class="row">
          <div>
            <label>Nominal Biaya</label>
            <input id="tx-fee-amount" inputmode="numeric" placeholder="0" autocomplete="off" value="${existingFee ? fmtMoneyInput(existingFee.amount, acctById(tx.accountId)?.currency) : ""}" />
          </div>
          <div>
            <label>Kategori Biaya</label>
            <select id="tx-fee-cat">
              ${expenseCats.map((c) => `<option value="${c.id}" ${c.id === feeCatDefault ? "selected" : ""}>${escapeHtml(c.icon || "📦")} ${escapeHtml(c.name)}</option>`).join("")}
            </select>
          </div>
        </div>
        <div id="fee-hint" class="sub"></div>
      </div>
    </div>`}

    <div style="margin-top:18px; display:flex; gap:8px;">
      ${existing ? `<button id="tx-delete" class="btn btn-danger">Hapus</button>` : ""}
      <button id="tx-save" class="btn btn-primary" style="flex:1">Simpan</button>
    </div>
  `);

  const amountInput = el.querySelector("#tx-amount");
  // Nominal ngikut currency akun sumber (USD boleh desimal) — lihat attachMoneyInput() utils.js.
  const srcCur = () => acctById(el.querySelector("#tx-account").value)?.currency;
  const amountMoney = attachMoneyInput(amountInput, srcCur);
  const parseMain = () => parseMoney(amountInput.value, srcCur());
  // Didaftarin SEBELUM listener change lain di #tx-account (fx/fee hint) — biar pas mereka jalan,
  // nominal udah dikonversi ke format currency akun yang baru.
  el.querySelector("#tx-account").addEventListener("change", () => amountMoney.sync());
  if (!existing) setTimeout(() => amountInput.focus(), 250);

  // Foto/link bukti (ditulis sheet Bayar Cicilan / piutang, wealth.js) — di sini cuma DITAMPILIN
  // (read-only, on demand dari collection attachments), nambahin foto tetap lewat sheet asalnya.
  const photoWrap = el.querySelector("#tx-photo-wrap");
  if (photoWrap) {
    getAttachment(existing.attachmentId).then((att) => {
      photoWrap.innerHTML = att?.data
        ? `<img src="${att.data}" alt="bukti" style="display:block; width:100%; border-radius:10px" />`
        : "⚠️ foto ga ketemu";
    }).catch(() => { photoWrap.textContent = "⚠️ foto gagal dimuat (offline & belum pernah dibuka?)"; });
  }

  // ---- Transfer lintas mata uang (IDR <-> USD) ----
  // Kalau akun asal & tujuan beda currency, akun tujuan ga boleh dikredit `amount` mentah (1.5jt
  // "dollar"). Field tambahan: `fxRate` (SELALU "1 USD = X IDR", apapun arahnya — sama kayak konsep
  // kurs di seluruh app) + `toAmount` (nominal yang DITERIMA tujuan, currency tujuan). Dua-duanya
  // saling ngitung: edit kurs → toAmount ke-hitung, edit toAmount → kurs ke-hitung (yang terakhir
  // diedit menang). Default kurs = effectiveRate(). Disimpan additive/opsional di transaksi —
  // `accountBalances()` (calc.js) pakai `toAmount` buat kredit tujuan kalau ada.
  const fxWrap = el.querySelector("#fx-wrap");
  const fxRateInput = el.querySelector("#tx-fx-rate");
  const toAmountInput = el.querySelector("#tx-to-amount");
  const fxHint = el.querySelector("#fx-hint");
  // Kurs bisa diketik "16250", "16.250", "16250.5", atau "16.250,5" — titik dianggap pemisah
  // ribuan CUMA kalau ada lebih dari satu ATAU dipakai bareng koma; selain itu titik = desimal.
  const parseDec = (v) => {
    const s = String(v).trim();
    const dots = (s.match(/\./g) || []).length;
    const normalized = (dots > 1 || (dots > 0 && s.includes(",")))
      ? s.replace(/\./g, "").replace(",", ".")
      : s.replace(",", ".");
    return parseFloat(normalized) || 0;
  };
  const fromAcct = () => acctById(el.querySelector("#tx-account").value);
  const toAcct = () => acctById(el.querySelector("#tx-to-account").value);
  const fxNeeded = () => type === "transfer" && !!fromAcct() && !!toAcct() && fromAcct().currency !== toAcct().currency;
  // Format nominal tujuan sesuai currency-nya: IDR pakai pemisah ribuan, USD desimal 2 digit.
  const fmtDest = (v) => (toAcct()?.currency === "USD" ? String(Math.round(v * 100) / 100) : fmtNum(Math.round(v)));
  const parseDest = () => (toAcct()?.currency === "USD"
    ? parseFloat(String(toAmountInput.value).replace(",", ".")) || 0
    : parseAmount(toAmountInput.value));
  const fxRateVal = () => parseDec(fxRateInput.value);
  // Konversi pakai kurs "IDR per USD": IDR→USD bagi, USD→IDR kali.
  const convert = (amt, rate) => (fromAcct()?.currency === "USD" ? amt * rate : (rate > 0 ? amt / rate : 0));
  const recomputeToAmount = () => {
    if (!fxNeeded()) return;
    const amt = parseMain();
    const rate = fxRateVal();
    toAmountInput.value = amt > 0 && rate > 0 ? fmtDest(convert(amt, rate)) : "";
    updateFxHint();
  };
  const recomputeRate = () => {
    if (!fxNeeded()) return;
    const amt = parseMain();
    const dest = parseDest();
    if (amt > 0 && dest > 0) {
      const rate = fromAcct().currency === "USD" ? dest / amt : amt / dest;
      fxRateInput.value = String(Math.round(rate * 100) / 100);
    }
    updateFxHint();
  };
  function updateFxHint() {
    if (!fxNeeded()) { fxHint.textContent = ""; return; }
    const dest = parseDest();
    fxHint.textContent = dest > 0
      ? `${fromAcct().name} −${fmtMoneyPlain(parseMain(), fromAcct().currency)} → ${toAcct().name} +${fmtMoneyPlain(dest, toAcct().currency)}`
      : "";
  }
  const syncFx = () => {
    const needed = fxNeeded();
    fxWrap.classList.toggle("hidden", !needed);
    if (!needed) return;
    el.querySelector("#tx-to-amount-label").textContent = `Diterima (${toAcct().currency})`;
    if (!fxRateInput.value) fxRateInput.value = String(existing?.fxRate || effectiveRate());
    // Transaksi lama yang udah punya toAmount: tampilin apa adanya (jangan ditimpa hasil hitung).
    if (existing?.toAmount != null && !toAmountInput.dataset.touched) toAmountInput.value = fmtDest(Number(existing.toAmount) || 0);
    else recomputeToAmount();
    updateFxHint();
  };
  fxRateInput.addEventListener("input", () => { toAmountInput.dataset.touched = "1"; recomputeToAmount(); });
  toAmountInput.addEventListener("input", () => { toAmountInput.dataset.touched = "1"; recomputeRate(); });
  amountInput.addEventListener("input", () => { if (fxRateVal() > 0) recomputeToAmount(); });
  el.querySelector("#tx-account").addEventListener("change", () => { toAmountInput.dataset.touched = "1"; syncFx(); });
  el.querySelector("#tx-to-account").addEventListener("change", () => { toAmountInput.dataset.touched = "1"; syncFx(); });

  const renderTypeButtons = () => {
    el.querySelectorAll(".type-toggle button").forEach((b) => {
      b.classList.toggle("active", b.dataset.type === type);
    });
    el.querySelector("#cat-section").classList.toggle("hidden", type === "transfer");
    el.querySelector("#to-acct-wrap").classList.toggle("hidden", type !== "transfer");
    syncFx();
    el.querySelector("#debt-section")?.classList.toggle("hidden", type !== "expense");
    el.querySelector("#acct-label").textContent = type === "transfer" ? "Dari Akun" : "Akun";
    // Biaya tambahan cuma relevan buat expense & transfer (income ga ada konsep "biaya" yang
    // motong akun yang sama — kalau income kepotong biaya, catat aja nominal bersihnya).
    el.querySelector("#fee-section")?.classList.toggle("hidden", type === "income");
    renderCatGrid();
    updateFeeHint();
  };

  const renderCatGrid = () => {
    const cats = state.categories.filter((c) => c.type === type);
    if (type !== "transfer" && !cats.find((c) => c.id === categoryId)) categoryId = cats[0]?.id || "";
    el.querySelector("#cat-grid").innerHTML = cats.map((c) => `
      <div class="cat-cell ${c.id === categoryId ? "active" : ""}" data-cat="${c.id}">
        <span class="em">${escapeHtml(c.icon || "📦")}</span><span>${escapeHtml(c.name)}</span>
      </div>`).join("");
    el.querySelectorAll("[data-cat]").forEach((cell) => {
      cell.onclick = () => { categoryId = cell.dataset.cat; renderCatGrid(); };
    });
  };

  // ---- Biaya tambahan ----
  const feeOn = el.querySelector("#tx-fee-on");
  const feeAmountInput = el.querySelector("#tx-fee-amount");
  const feeHint = el.querySelector("#fee-hint");
  // Biaya motong akun yang SAMA → format & parse-nya ikut currency akun itu juga.
  const feeMoney = feeAmountInput ? attachMoneyInput(feeAmountInput, srcCur) : null;
  el.querySelector("#tx-account").addEventListener("change", () => feeMoney?.sync());

  function updateFeeHint() {
    if (!feeHint) return;
    if (!feeOn?.checked) { feeHint.textContent = ""; return; }
    const acct = state.accounts.find((a) => a.id === el.querySelector("#tx-account").value);
    const main = parseMain();
    const fee = parseMoney(feeAmountInput.value, srcCur());
    // Insight yang beneran kepake: TOTAL yang keluar dari akun sumber. Buat transfer ini penting
    // — yang nyampe ke akun tujuan cuma nominal utama, tapi yang kepotong = utama + biaya.
    feeHint.textContent = fee > 0
      ? `Total keluar dari ${acct?.name || "akun"}: ${fmtMoneyPlain(main + fee, acct?.currency)}`
      : "";
  }
  if (feeOn) {
    feeOn.onchange = () => {
      el.querySelector("#fee-fields").classList.toggle("hidden", !feeOn.checked);
      if (feeOn.checked) setTimeout(() => feeAmountInput.focus(), 60);
      updateFeeHint();
    };
    feeAmountInput.addEventListener("input", updateFeeHint);
    amountInput.addEventListener("input", updateFeeHint);
    el.querySelector("#tx-account").addEventListener("change", updateFeeHint);
  }

  el.querySelectorAll(".type-toggle button").forEach((b) => {
    b.onclick = () => { type = b.dataset.type; renderTypeButtons(); };
  });
  renderTypeButtons();

  el.querySelector("[data-close]").onclick = closeSheet;

  el.querySelector("#tx-save").onclick = async () => {
    const amount = parseMain();
    const date = el.querySelector("#tx-date").value;
    const time = el.querySelector("#tx-time").value || DEFAULT_TX_TIME;
    const accountId = el.querySelector("#tx-account").value;
    const toAccountId = el.querySelector("#tx-to-account").value;
    const note = el.querySelector("#tx-note").value.trim();

    // Biaya tambahan: aktif cuma kalau checkbox nyala DAN tipenya bukan income (section-nya
    // ke-hide pas income, tapi checkbox-nya bisa aja masih ke-check dari sebelum ganti tipe).
    const feeActive = !!feeOn?.checked && type !== "income";
    const feeAmount = feeActive ? parseMoney(feeAmountInput.value, srcCur()) : 0;
    const feeCategoryId = el.querySelector("#tx-fee-cat")?.value || null;

    if (!amount || amount <= 0) return toast("Isi nominalnya dulu");
    if (!date) return toast("Tanggal belum diisi");
    if (type !== "transfer" && !categoryId) return toast("Pilih kategori");
    if (type === "transfer" && accountId === toAccountId) return toast("Akun asal & tujuan sama");
    if (feeActive && feeAmount <= 0) return toast("Isi nominal biayanya, atau matiin biaya tambahan");
    if (feeActive && !feeCategoryId) return toast("Pilih kategori biaya");
    const fxActive = fxNeeded();
    const toAmount = fxActive ? parseDest() : null;
    const fxRate = fxActive ? fxRateVal() : null;
    if (fxActive && !(toAmount > 0)) return toast("Isi kurs atau nominal yang diterima");

    const data = {
      type, amount, date, time, month: monthOf(date),
      accountId, note,
      categoryId: type === "transfer" ? null : categoryId,
      toAccountId: type === "transfer" ? toAccountId : null,
      // Lintas mata uang doang; transfer se-currency (atau bukan transfer) → null, biar
      // accountBalances() fallback ke `amount` kayak biasa (dan field lama ke-clear pas edit).
      toAmount, fxRate,
      debtId: type === "expense" ? (el.querySelector("#tx-debt")?.value || null) : null,
    };

    // Warning over-limit kartu kredit: NON-BLOCKING (tetap disimpan kalau lanjut) — dicek
    // cuma buat expense (belanja pakai CC), bukan transfer/income. "sisa" di pesan = limit yang
    // masih ada SEBELUM transaksi ini (biar user ngerti seberapa jauh dia ngelewatinnya).
    let overLimitMsg = null;
    if (type === "expense") {
      const acct = state.accounts.find((x) => x.id === accountId);
      const limit = acct && isCreditAccount(acct) ? Number(acct.creditLimit) || 0 : 0;
      if (limit > 0) {
        const bal = accountBalances();
        let currentBal = bal[accountId] || 0;
        // Lagi edit transaksi expense ber-akun SAMA -> balikin dulu efek amount LAMA-nya,
        // biar "after" yang dihitung representasi state SETELAH edit ini (ga dobel ke-apply).
        if (existing && existing.type === "expense" && existing.accountId === accountId) {
          currentBal += Number(existing.amount) || 0;
        }
        // Biaya tambahan motong akun yang SAMA, jadi ikut dihitung di sini — kalau ngga,
        // warning limit bisa meleset persis sebesar biayanya.
        if (existingFee && existingFee.accountId === accountId) {
          currentBal += Number(existingFee.amount) || 0;
        }
        const usedBefore = currentBal < 0 ? -currentBal : 0;
        const afterBal = currentBal - amount - feeAmount;
        const usedAfter = afterBal < 0 ? -afterBal : 0;
        if (usedAfter > limit) {
          overLimitMsg = `Transaksi ini melewati limit kartu (sisa ${fmtMoneyPlain(Math.max(0, limit - usedBefore), acct.currency)})`;
        }
      }
    }

    // Simpan preferensi terakhir untuk quick-add berikutnya
    localStorage.setItem(LAST_KEY, JSON.stringify({ accountId, categoryId }));

    closeSheet();
    try {
      // Biaya tambahan = transaksi expense TERPISAH ber-`feeOfTxId` (bukan field di `data`) —
      // akun & tanggal/jam ikut induknya, nominalnya berdiri sendiri. Karena dia expense biasa,
      // saldo/cashflow/budget/report otomatis kehitung tanpa perubahan di kalkulasi manapun.
      const feeData = (parentId) => ({
        type: "expense", amount: feeAmount, date, time, month: monthOf(date),
        accountId, categoryId: feeCategoryId, toAccountId: null, debtId: null,
        feeOfTxId: parentId,
        note: note ? `Biaya: ${note}` : "Biaya tambahan",
      });

      if (existing) {
        await patch("transactions", existing.id, data);
        // Sinkronin transaksi biayanya: ada→update, baru→bikin, dimatiin→hapus.
        if (feeActive && existingFee) await patch("transactions", existingFee.id, feeData(existing.id));
        else if (feeActive) await add("transactions", feeData(existing.id));
        else if (existingFee) await remove("transactions", existingFee.id);
        toast(overLimitMsg ? `Diupdate ✓ ⚠️ ${overLimitMsg}` : "Transaksi diupdate ✓", overLimitMsg ? 4500 : 2200);
      } else {
        const ref = await add("transactions", data);
        if (feeActive) await add("transactions", feeData(ref.id));
        toast(overLimitMsg ? `Tersimpan ✓ ⚠️ ${overLimitMsg}` : "Tersimpan ✓", overLimitMsg ? 4500 : 2200);
      }
    } catch (e) { console.error(e); toast("Gagal menyimpan"); }
  };

  if (existing) {
    el.querySelector("#tx-delete").onclick = async () => {
      if (!confirmDialog(existingFee
        ? `Hapus transaksi ini? Biaya tambahannya (${fmtMoneyPlain(existingFee.amount, acctById(existing.accountId)?.currency)}) ikut kehapus.`
        : "Hapus transaksi ini?")) return;
      closeSheet();
      await remove("transactions", existing.id);
      toast("Dihapus");
    };
  }
}

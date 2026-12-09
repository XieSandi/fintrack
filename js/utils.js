// ---------- Format ----------
// Plain (tanpa span.blur-num) — buat konteks non-DOM kayak generate .md/text, di mana
// blur mode ga relevan (dan HTML tag bakal ngerusak output). fmtIDR/fmtUSD/fmtMoney di
// bawah ini tetap wrapper HTML-nya buat semua pemakaian existing di view (biar blur mode
// ga regresi) — cuma reuse logic format dari sini.
export const fmtIDRPlain = (n) => `Rp ${Math.round(n || 0).toLocaleString("id-ID")}`;
export const fmtUSDPlain = (n) =>
  `$${(n || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmtMoneyPlain = (n, cur = "IDR") => (cur === "USD" ? fmtUSDPlain(n) : fmtIDRPlain(n));

// Blur mode nge-mask pakai asterisk (bukan CSS filter:blur lagi). Mask-nya **PANJANG TETAP**
// (`BLUR_MASK`), BUKAN sepanjang teks asli kayak dulu — panjang yang ngikutin nominal itu sendiri
// udah bocorin ordo angkanya (Rp 50.000 vs Rp 1.500.000 beda jumlah asterisk = ketebak). Teks
// aslinya dibungkus `<span class="bn-real">` supaya CSS bisa `display:none`-in dia pas blur
// (lebar box ikut collapse ke lebar mask — kalau cuma visibility:hidden, lebarnya masih selebar
// angka asli dan tetep ketebak, apalagi di kolom rata-kanan). Mask-nya sendiri di-hardcode di CSS
// (`body.blur-mode .blur-num::after`, style.css), jadi mustahil ada span yang panjangnya beda.
// BLUR_MASK di sini cuma buat konteks NON-DOM yang ga kena CSS (tick Chart.js di wealth.js).
export const BLUR_MASK = "******";
export const blurNum = (text) => `<span class="blur-num"><span class="bn-real">${text}</span></span>`;
export const fmtIDR = (n) => blurNum(fmtIDRPlain(n));
export const fmtUSD = (n) => blurNum(fmtUSDPlain(n));
export const fmtMoney = (n, cur = "IDR") => (cur === "USD" ? fmtUSD(n) : fmtIDR(n));

export const fmtNum = (n) => (n || 0).toLocaleString("id-ID");

// Angka ringkas ("2.1JT", "500rb") — dipakai tab summary Wealth + baris pace Main Milestone.
export const fmtShort = (n) => {
  const abs = Math.abs(n);
  if (abs >= 1e9) return (n / 1e9).toFixed(2) + "M";
  if (abs >= 1e6) return (n / 1e6).toFixed(1) + "jt";
  if (abs >= 1e3) return (n / 1e3).toFixed(0) + "rb";
  return String(Math.round(n));
};

// Baris pace di bawah progress bar Main Milestone (Home + Wealth, SATU tempat biar wording
// ga kepisah dua versi). Plain text (ga ada markup) — dipakai baik di DOM maupun laporan .md.
// Return null kalau ga ada apa-apa buat ditampilkan (targetDate kosong, lihat milestoneProgress()).
export function milestonePaceLine(mp) {
  if (mp.targetDatePassed) return "⚠️ Target date udah lewat, belum tercapai — pertimbangkan set ulang di Setting.";
  if (mp.neededPerMonth === undefined) return null;
  let line = `Sisa ${mp.monthsLeft} bulan · perlu ± Rp${fmtShort(mp.neededPerMonth)}/bln`;
  if (mp.avgSurplus3m !== undefined) {
    line += ` · surplus rata-rata lo Rp${fmtShort(mp.avgSurplus3m)}/bln`;
    line += mp.onTrack ? " → on track ✓" : ` → kurang ± Rp${fmtShort(mp.neededPerMonth - mp.avgSurplus3m)}/bln`;
  }
  return line;
}

// Parse "1.500.000" / "1500000" -> 1500000
export const parseAmount = (s) => {
  if (typeof s === "number") return s;
  const clean = String(s || "").replace(/[^\d,.-]/g, "").replace(/\./g, "").replace(",", ".");
  return parseFloat(clean) || 0;
};

// Live thousand-separator for inputs. `allowNegative` (default false) pertahanin tanda minus di
// DEPAN — default-nya SENGAJA di-strip (input nominal transaksi ga boleh negatif), tapi reconcile
// saldo (accounts.js) butuh angka minus (rekening overdraft / kartu kredit kelebihan bayar) —
// dulu minus-nya kebuang diam-diam di sini, jadi saldo aktual ga pernah bisa diketik negatif.
export const attachThousands = (input, { allowNegative = false } = {}) => {
  input.addEventListener("input", () => {
    const neg = allowNegative && /^\s*-/.test(input.value);
    const raw = input.value.replace(/[^\d]/g, "");
    input.value = (neg ? "-" : "") + (raw ? Number(raw).toLocaleString("id-ID") : "");
  });
};

// Input nominal yang ngikut CURRENCY AKUN: IDR → format ribuan (perilaku attachThousands), USD →
// desimal polos (maks 2 angka di belakang koma; koma/titik dua-duanya diterima). attachThousands
// ngebuang semua non-digit, jadi di akun USD "12.50" kebaca 1.250 — helper ini gantinya buat input
// yang akunnya bisa USD. `getCurrency()` dipanggil ulang tiap dibutuhin (akun di dropdown bisa
// ganti); panggil `.sync()` abis akun berubah biar nilai yang udah diketik dikonversi formatnya.
// Pasangan parse/format-nya: parseMoney() & fmtMoneyInput() — JANGAN parseAmount() buat input ini.
export const parseMoney = (s, cur = "IDR") =>
  (cur === "USD" ? parseFloat(String(s || "").replace(",", ".")) || 0 : parseAmount(s));
export const fmtMoneyInput = (n, cur = "IDR") =>
  (!n ? "" : cur === "USD" ? String(Math.round(n * 100) / 100) : fmtNum(n));
export const attachMoneyInput = (input, getCurrency) => {
  let cur = getCurrency() || "IDR";
  const applyMode = () => { input.inputMode = cur === "USD" ? "decimal" : "numeric"; };
  applyMode();
  input.addEventListener("input", () => {
    if (cur === "USD") {
      let v = input.value.replace(",", ".").replace(/[^\d.]/g, "");
      const i = v.indexOf(".");
      if (i !== -1) v = v.slice(0, i + 1) + v.slice(i + 1).replace(/\./g, "").slice(0, 2);
      input.value = v;
    } else {
      const raw = input.value.replace(/[^\d]/g, "");
      input.value = raw ? Number(raw).toLocaleString("id-ID") : "";
    }
  });
  return {
    sync: () => {
      const next = getCurrency() || "IDR";
      if (next === cur) return;
      const n = parseMoney(input.value, cur);
      cur = next;
      applyMode();
      input.value = fmtMoneyInput(cur === "USD" ? n : Math.round(n), cur);
    },
  };
};

// ---------- Dates ----------
// Format Date object -> "YYYY-MM-DD" pakai komponen LOCAL device (getFullYear/getMonth/getDate),
// BUKAN toISOString() (itu UTC -- di WIB antara jam 00:00-07:00 bisa mundur satu hari kalender).
// toISOString() sendiri tetep OK buat timestamp MOMEN (createdAt, lastBackupAt, dll), cuma
// jangan dipakai buat representasi tanggal kalender.
export const toDateStr = (d) => {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export const todayStr = () => toDateStr(new Date());
export const monthOf = (dateStr) => dateStr.slice(0, 7);
export const currentMonth = () => todayStr().slice(0, 7);

// Jam SEKARANG "HH:MM" (local time, pola sama todayStr/toDateStr — JANGAN toISOString()).
// Dipakai buat default field `time` transaksi BARU (TASK-5) — user bisa ubah manual.
export const nowTimeStr = () => {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

// Fallback `time` buat transaksi yang belum punya field ini — data lama pra-fitur TASK-5, ATAU
// jalur tulis transaksi yang sengaja ga punya time picker sendiri (reconcile, dll). Dianggap
// paling awal hari itu (00:01), BUKAN "sekarang" — biar transaksi baru yang beneran dicatat hari
// yang sama SELALU muncul di atas data lama pas di-sort (lihat calc.js compareTxDateTime()).
export const DEFAULT_TX_TIME = "00:01";

// Jumlah hari di suatu bulan (month 1-indexed, kayak dayOfMonth di mana-mana).
// Dipakai buat clamp dayOfMonth template recurring (tgl 31 di bulan 30 hari, dst).
export const daysInMonth = (year, month) => new Date(year, month, 0).getDate();

export const monthLabel = (m) => {
  const [y, mo] = m.split("-");
  const names = ["Jan","Feb","Mar","Apr","Mei","Jun","Jul","Agt","Sep","Okt","Nov","Des"];
  return `${names[+mo - 1]} ${y}`;
};

export const addMonths = (m, delta) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(y, mo - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

export const lastNMonths = (n, from = currentMonth()) => {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(addMonths(from, -i));
  return out;
};

export const dateLabel = (dateStr) => {
  const d = new Date(dateStr + "T00:00:00");
  const today = todayStr();
  if (dateStr === today) return "Hari ini";
  const yest = new Date(); yest.setDate(yest.getDate() - 1);
  if (dateStr === toDateStr(yest)) return "Kemarin";
  return d.toLocaleDateString("id-ID", { weekday: "short", day: "numeric", month: "short" });
};

// ---------- Toast ----------
let toastTimer;
export const toast = (msg, ms = 2200) => {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), ms);
};

// ---------- Copy ke clipboard ----------
// SATU tempat buat semua fitur copy (nomor rekening di accounts.js, laporan .md di settings.js) —
// jangan panggil navigator.clipboard langsung lagi di view. `navigator.clipboard` butuh secure
// context (app ini HTTPS, aman) TAPI bisa gagal juga karena izin/WebView lama, makanya ada
// fallback execCommand. WAJIB dipanggil dari dalam handler gesture user (onclick) — dua-duanya
// ditolak browser kalau dipanggil di luar itu.
export async function copyText(text, okMsg = "Disalin ✓", failMsg = "Gagal menyalin") {
  const value = String(text ?? "");
  if (!value) { toast(failMsg); return false; }
  try {
    await navigator.clipboard.writeText(value);
    toast(okMsg);
    return true;
  } catch (e) {
    try {
      const ta = document.createElement("textarea");
      ta.value = value;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed; top:-1000px; opacity:0";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, value.length); // iOS: select() doang ga cukup
      const ok = document.execCommand("copy");
      ta.remove();
      toast(ok ? okMsg : failMsg);
      return ok;
    } catch (e2) {
      console.warn("copyText:", e, e2);
      toast(failMsg);
      return false;
    }
  }
}

// ---------- Bottom sheet ----------
const sheetEl = () => document.getElementById("sheet");
const backdropEl = () => document.getElementById("sheet-backdrop");

export const openSheet = (html) => {
  sheetEl().innerHTML = html;
  sheetEl().classList.remove("hidden");
  backdropEl().classList.remove("hidden");
  document.body.style.overflow = "hidden";
  return sheetEl();
};

export const closeSheet = () => {
  sheetEl().classList.add("hidden");
  backdropEl().classList.add("hidden");
  sheetEl().innerHTML = "";
  document.body.style.overflow = "";
};

export const sheetHead = (title) => `
  <div class="sheet-head">
    <div class="sheet-title">${title}</div>
    <button class="sheet-close" data-close>✕</button>
  </div>`;

// ---------- Misc ----------
export const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const confirmDialog = (msg) => window.confirm(msg);

// ---------- Blur mode (sembunyikan angka nominal) ----------
const BLUR_KEY = "fintrack_blur";
export const isBlurred = () => localStorage.getItem(BLUR_KEY) === "1";
export const applyBlurred = (on) => document.body.classList.toggle("blur-mode", on);
export const setBlurred = (on) => {
  localStorage.setItem(BLUR_KEY, on ? "1" : "0");
  applyBlurred(on);
  // Toggle blur SENGAJA ga nge-re-render view (mask teks murni CSS lewat class `blur-mode`) —
  // TAPI canvas Chart.js ga kena CSS sama sekali, jadi chart yang lagi kebuka bakal basi sampai
  // di-redraw. Event ini yang ngasih tau view ber-chart buat `chart.update()` (lihat listener
  // "blurchange" di wealth.js). Pakai event, BUKAN import langsung, biar utils.js tetep ga
  // gantung ke view manapun.
  window.dispatchEvent(new CustomEvent("blurchange", { detail: { blurred: on } }));
};

// ---------- Drag-to-reorder (Pointer Events, jalan di touch & mouse) ----------
// HTML5 drag-and-drop SENGAJA ga dipakai — ga jalan di touch iOS Safari. Item = anak langsung
// `listEl` yang punya `data-id`; drag cuma dari elemen `handle` (selector) biar row yang clickable
// (buka sheet edit) tetap bisa di-tap biasa. Handle WAJIB `touch-action:none` (CSS .drag-handle)
// supaya browser ga ngambil gesture-nya buat scroll. DOM direorder LIVE pas gerak; `onReorder(ids)`
// dipanggil sekali pas lepas kalau beneran geser (bukan tap). Klik yang nyusul abis drag ditelan
// (capture) biar onclick row ga ke-trigger.
export function makeSortable(listEl, { handle = "[data-drag-handle]", onReorder }) {
  let dragEl = null, startY = 0, lastY = 0, moved = false;
  const items = () => [...listEl.children].filter((c) => c.dataset.id);
  listEl.addEventListener("pointerdown", (e) => {
    const h = e.target.closest(handle);
    if (!h || !listEl.contains(h)) return;
    dragEl = h.closest("[data-id]");
    if (!dragEl) return;
    e.preventDefault();
    moved = false; startY = lastY = e.clientY;
    dragEl.classList.add("dragging");
    try { h.setPointerCapture(e.pointerId); } catch {}
  });
  listEl.addEventListener("pointermove", (e) => {
    if (!dragEl) return;
    const y = e.clientY;
    if (Math.abs(y - startY) > 4) moved = true;
    const dir = y > lastY ? 1 : y < lastY ? -1 : 0;
    lastY = y;
    if (!dir) return;
    const sib = dir > 0 ? dragEl.nextElementSibling : dragEl.previousElementSibling;
    if (!sib || !sib.dataset.id) return;
    const r = sib.getBoundingClientRect();
    const mid = r.top + r.height / 2;
    if (dir > 0 && y > mid) sib.after(dragEl);
    else if (dir < 0 && y < mid) sib.before(dragEl);
  });
  const end = async () => {
    if (!dragEl) return;
    const el = dragEl;
    dragEl = null;
    el.classList.remove("dragging");
    if (!moved) return;
    el.dataset.justDragged = "1";
    setTimeout(() => { delete el.dataset.justDragged; }, 350);
    await onReorder(items().map((c) => c.dataset.id));
  };
  listEl.addEventListener("pointerup", end);
  listEl.addEventListener("pointercancel", end);
  listEl.addEventListener("click", (e) => {
    const el = e.target.closest("[data-id]");
    if (el?.dataset.justDragged) { e.stopPropagation(); e.preventDefault(); }
  }, true);
}

// ---------- Foto lampiran: kompres di client ----------
// Foto (bukti transfer/pembayaran piutang) disimpan sebagai data URL JPEG di Firestore (collection
// `attachments`, lihat db.js) — BUKAN Firebase Storage (ga di-init di firebase.js, dan upload-nya
// ga ikut offline persistence Firestore). Dokumen Firestore maks 1 MiB → WAJIB dikompres: resize
// sisi terpanjang ke `maxDim` + JPEG quality, turun bertahap sampai ≤ `maxBytes` (diukur dari
// PANJANG DATA URL-nya, bukan byte JPEG mentah — itu yang beneran kesimpen di dokumen). Target
// 450KB (bukan mepet 1 MiB): foto ikut masuk cache offline Firestore (default 40 MB, LRU) — foto
// gede bisa ngusir data transaksi dari cache. Browser modern udah apply orientasi EXIF pas decode
// <img>, jadi hasil canvas-nya ga kebalik.
export async function compressImage(file, { maxDim = 1280, maxBytes = 450_000 } = {}) {
  const dataUrl = await new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = () => rej(new Error("gagal baca file"));
    r.readAsDataURL(file);
  });
  const img = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("bukan gambar valid"));
    i.src = dataUrl;
  });
  const attempts = [[maxDim, 0.75], [maxDim, 0.55], [960, 0.5], [720, 0.42]];
  for (const [dim, q] of attempts) {
    const scale = Math.min(1, dim / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * scale));
    c.height = Math.max(1, Math.round(img.height * scale));
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    const out = c.toDataURL("image/jpeg", q);
    if (out.length <= maxBytes) return out;
  }
  throw new Error("Foto masih terlalu besar setelah dikompres");
}

// ---------- Hard refresh (user-triggered) ----------
// Unregister semua SW + hapus semua Cache Storage, baru reload — buat lepas dari
// versi app yang nyangkut (SW lama/cache basi) tanpa nunggu update otomatis.
export async function hardRefresh() {
  try {
    if ("serviceWorker" in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
  } catch (e) {
    console.warn("hardRefresh:", e);
  } finally {
    location.reload();
  }
}

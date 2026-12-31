// Powers the mobile-first Student Portal with Cash-first + 12-digit UPI UTR, tickets, and PDF receipts.
// Fetches config, bills, payments config, settlement, and tickets strictly via js/api/*.js.
import { changeStudentPin, fetchConfig } from "../api/authApi.js";
import {
  fetchPaymentProof,
  fetchPaymentsConfig,
  fetchStudentBills,
  fetchStudentBootstrap,
  submitStudentUpiUtr,
} from "../api/billApi.js";
import { clearAllDisplayCaches, readDisplayCache, writeDisplayCache } from "../api/cacheHelper.js";
import { fetchBoarderSettlement } from "../api/boarderApi.js";
import { createTicket, fetchMyTickets } from "../api/ticketApi.js";
import { initIcons, initPwaInstall, initTiltEffects, showToast } from "./effects3d.js";
import { downloadSettlementReceiptPdf, printBillReceipt } from "./receiptPdf.js";

const state = {
  pgName: "Santi Villa",
  enableUpiUtr: true,
  upiIds: [],
  upiName: "Santi Villa PG",
  upiAccountName: "",
  boarder: null,
  currentBill: null,
  selectedProofDataUrl: null,
  proofCache: new Map(),
  bills: [],
  historyPage: 1,
  historyLimit: 10,
  historyTotal: 0,
  historyTotalPages: 1,
  historyStatus: "ALL",
  historySearch: "",
  tickets: [],
  ticketPage: 1,
  ticketLimit: 10,
  ticketTotal: 0,
  ticketTotalPages: 1,
  ticketStatus: "ALL",
};

function debounce(fn, delayMs = 300) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatInr(amount) {
  const num = Number(amount || 0);
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: num % 1 === 0 ? 0 : 2,
  }).format(num);
}

function formatMonthLabel(monthStr) {
  if (!/^\d{4}-\d{2}$/.test(String(monthStr || ""))) {
    return String(monthStr || "Current Month");
  }
  const [year, month] = monthStr.split("-").map(Number);
  const date = new Date(year, month - 1, 1);
  return date.toLocaleDateString("en-IN", { month: "long", year: "numeric" });
}

function getStudentSession() {
  const role = window.sessionStorage.getItem("sv_role");
  const token = window.sessionStorage.getItem("sv_token");
  const rawBoarder = window.sessionStorage.getItem("sv_boarder");
  if (role !== "student" || !token || !rawBoarder) {
    window.sessionStorage.clear();
    window.location.href = "index.html";
    return null;
  }
  try {
    return JSON.parse(rawBoarder);
  } catch {
    window.sessionStorage.clear();
    window.location.href = "index.html";
    return null;
  }
}

async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.className = "sr-only";
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  ta.remove();
}

function renderStudentHeader() {
  const pgEl = document.getElementById("student-pg-name");
  const metaEl = document.getElementById("student-header-meta");
  if (pgEl) {
    pgEl.textContent = state.pgName;
  }
  if (metaEl && state.boarder) {
    metaEl.textContent = `${state.boarder.name} • Room ${state.boarder.room_no}`;
  }

  if (state.boarder) {
    const roomEl = document.getElementById("profile-room");
    const depEl = document.getElementById("profile-deposit");
    const foodEl = document.getElementById("profile-food");
    if (roomEl) {
      roomEl.textContent = `Room ${state.boarder.room_no} (${state.boarder.floor === "1st Floor" ? "1st Fl" : "GF"})`;
    }
    if (depEl) {
      depEl.textContent = formatInr(state.boarder.security_deposit || 0);
    }
    if (foodEl) {
      foodEl.textContent = state.boarder.food_opt_in ? "Opted In" : "Opted Out";
    }
  }
}

function renderUpiConfigUi() {
  const handlesList = document.getElementById("upi-handles-list");
  const hintEl = document.getElementById("upi-account-hint");
  const paidToWrap = document.getElementById("upi-paid-to-wrap");
  const paidToSelect = document.getElementById("upi-paid-to-select");

  if (handlesList) {
    if (state.upiIds.length) {
      handlesList.innerHTML = state.upiIds
        .map(
          (id) => `
          <button type="button" class="upi-copy-chip" data-copy-upi="${escapeHtml(id)}">
            <span>${escapeHtml(id)}</span>
            <i data-lucide="copy" class="icon-sm"></i>
          </button>
        `
        )
        .join("");
    } else {
      handlesList.innerHTML = '<span class="boarder-cell-sub">Ask Admin for official PG UPI ID before paying.</span>';
    }
  }

  if (hintEl) {
    if (state.upiAccountName) {
      hintEl.textContent = `Recipient Name: ${state.upiAccountName} (${state.upiName})`;
      hintEl.classList.remove("is-hidden");
    } else {
      hintEl.classList.add("is-hidden");
    }
  }

  if (paidToSelect && paidToWrap) {
    paidToSelect.innerHTML = "";
    state.upiIds.forEach((id) => {
      const opt = document.createElement("option");
      opt.value = id;
      opt.textContent = id;
      paidToSelect.appendChild(opt);
    });
    paidToWrap.classList.toggle("is-hidden", state.upiIds.length === 0);
  }
  initIcons();
}

function renderPaymentInfoBox(bill) {
  const cashBox = document.getElementById("cash-payment-box");
  const titleEl = document.getElementById("cash-payment-title");
  const descEl = document.getElementById("cash-payment-desc");
  const rejectedBox = document.getElementById("upi-rejected-banner");
  const rejectedReasonEl = document.getElementById("upi-rejected-reason");
  const pendingBox = document.getElementById("upi-pending-banner");
  const pendingDetailsEl = document.getElementById("upi-pending-details");
  const waProofBtn = document.getElementById("send-wa-proof-btn");
  const upiToggleWrap = document.getElementById("upi-toggle-wrap");

  if (!cashBox || !rejectedBox || !pendingBox || !upiToggleWrap) {
    return;
  }

  if (!bill) {
    cashBox.classList.add("is-hidden");
    rejectedBox.classList.add("is-hidden");
    pendingBox.classList.add("is-hidden");
    upiToggleWrap.classList.add("is-hidden");
    return;
  }

  const status = String(bill.status || "PENDING").toUpperCase();
  const isPaid = status === "PAID";
  const isPendingVerif = status === "PENDING_VERIFICATION";
  const latestPay = bill.latest_payment || null;
  const isRejected = !isPaid && !isPendingVerif && latestPay && String(latestPay.status).toUpperCase() === "REJECTED";

  cashBox.classList.remove("is-hidden");
  cashBox.classList.toggle("is-settled", isPaid);

  if (isPaid) {
    const mode = String(bill.payment_mode || "CASH").toUpperCase();
    const isUpi = mode === "UPI_UTR" || mode === "UPI";
    titleEl.textContent = isUpi
      ? `Paid via UPI${bill.utr_number ? ` (UTR ${bill.utr_number})` : ""}`
      : "Paid via Cash";
    descEl.textContent = "Your bill for this month is settled. Download your official PDF receipt below.";
    rejectedBox.classList.add("is-hidden");
    pendingBox.classList.add("is-hidden");
    upiToggleWrap.classList.add("is-hidden");
    return;
  }

  if (isPendingVerif) {
    titleEl.textContent = "Preferred Payment: Cash (Pay directly to Sagar Da)";
    descEl.textContent = "Your UPI UTR is awaiting Admin verification.";
    rejectedBox.classList.add("is-hidden");
    pendingBox.classList.remove("is-hidden");
    upiToggleWrap.classList.add("is-hidden");

    const utrVal = bill.utr_number || latestPay?.utr_number || "-";
    const appVal = bill.payment_app || latestPay?.payment_app || "UPI";
    if (pendingDetailsEl) {
      pendingDetailsEl.textContent = `Submitted UTR: ${utrVal} • App: ${appVal}`;
    }
    const hasProof = Boolean(latestPay?.has_proof);
    const proofBadge = document.getElementById("upi-pending-proof-badge");
    const viewProofBtn = document.getElementById("view-my-proof-btn");
    const inlineImg = document.getElementById("student-inline-proof-img");
    const inlineFallback = document.getElementById("student-inline-proof-fallback");
    proofBadge?.classList.toggle("is-hidden", !hasProof);
    if (viewProofBtn) {
      const paymentId = hasProof && latestPay?.id ? Number(latestPay.id) : 0;
      viewProofBtn.classList.toggle("is-hidden", !paymentId);
      viewProofBtn.dataset.paymentId = paymentId ? String(paymentId) : "";
      if (paymentId) {
        const cached = state.proofCache.get(paymentId);
        if (cached?.proof_image && inlineImg) {
          inlineImg.src = cached.proof_image;
          inlineImg.classList.remove("is-hidden");
          inlineFallback?.classList.add("is-hidden");
          viewProofBtn.classList.remove("is-loading");
        } else {
          inlineImg?.classList.add("is-hidden");
          inlineFallback?.classList.add("is-hidden");
          viewProofBtn.classList.add("is-loading");
          fetchPaymentProof(paymentId)
            .then((res) => {
              if (!res?.proof_image) {
                return;
              }
              state.proofCache.set(paymentId, res);
              if (Number(viewProofBtn.dataset.paymentId) !== paymentId) {
                return;
              }
              if (inlineImg) {
                inlineImg.src = res.proof_image;
                inlineImg.classList.remove("is-hidden");
              }
              viewProofBtn.classList.remove("is-loading");
              inlineFallback?.classList.add("is-hidden");
            })
            .catch(() => {
              if (Number(viewProofBtn.dataset.paymentId) !== paymentId) {
                return;
              }
              viewProofBtn.classList.remove("is-loading");
              inlineFallback?.classList.remove("is-hidden");
            });
        }
      }
    }
    if (waProofBtn) {
      const proofUrl = bill.whatsapp_proof_url || "";
      waProofBtn.classList.toggle("is-hidden", !proofUrl);
      waProofBtn.href = proofUrl || "#";
    }
    return;
  }

  // Unpaid bill state (Cash primary + optional UPI 12-digit UTR collapsible)
  titleEl.textContent = "Preferred Payment: Cash (Pay directly to Sagar Da)";
  descEl.textContent =
    "Pay cash directly to Sagar Da / Admin for instant approval. If you paid online via UPI, submit your 12-digit UTR below.";
  pendingBox.classList.add("is-hidden");

  if (isRejected) {
    rejectedBox.classList.remove("is-hidden");
    if (rejectedReasonEl) {
      rejectedReasonEl.textContent = latestPay.admin_note || "UTR did not match. Please verify and resubmit.";
    }
  } else {
    rejectedBox.classList.add("is-hidden");
  }

  upiToggleWrap.classList.toggle("is-hidden", !state.enableUpiUtr);
}

function renderCurrentBill() {
  const card = document.getElementById("current-bill-card");
  const emptyBox = document.getElementById("current-bill-empty");
  const receiptBtn = document.getElementById("download-receipt-btn");

  const bill = state.currentBill;
  if (!bill) {
    card?.classList.add("is-hidden");
    emptyBox?.classList.remove("is-hidden");
    if (receiptBtn) {
      receiptBtn.disabled = true;
    }
    renderPaymentInfoBox(null);
    return;
  }

  card?.classList.remove("is-hidden");
  emptyBox?.classList.add("is-hidden");

  const status = String(bill.status || "PENDING").toUpperCase();
  const isPaid = status === "PAID";
  const isPendingVerif = status === "PENDING_VERIFICATION";
  const isOverdue = Boolean(bill.is_overdue) && !isPaid && !isPendingVerif;

  document.getElementById("current-bill-month").textContent = formatMonthLabel(bill.billing_month);
  document.getElementById("current-bill-total").textContent = formatInr(bill.total_amount);

  const badgeEl = document.getElementById("current-bill-status");
  if (badgeEl) {
    if (isPaid) {
      badgeEl.className = "status-pill status-paid";
      badgeEl.innerHTML = '<i data-lucide="check-circle-2" class="icon-sm"></i><span>PAID</span>';
    } else if (isPendingVerif) {
      badgeEl.className = "status-pill status-pending";
      badgeEl.innerHTML = '<i data-lucide="hourglass" class="icon-sm"></i><span>PENDING VERIFICATION</span>';
    } else if (isOverdue) {
      badgeEl.className = "status-pill status-overdue";
      badgeEl.innerHTML = '<i data-lucide="alert-triangle" class="icon-sm"></i><span>OVERDUE</span>';
    } else {
      badgeEl.className = "status-pill status-pending";
      badgeEl.innerHTML = '<i data-lucide="clock" class="icon-sm"></i><span>UNPAID</span>';
    }
  }

  document.getElementById("line-rent").textContent = formatInr(bill.rent);
  document.getElementById("line-electricity").textContent = formatInr(bill.electricity_share);
  document.getElementById("line-water").textContent = formatInr(bill.water_share);

  const foodEl = document.getElementById("line-food");
  const foodOpted = Boolean(bill.food_opt_in) || Number(bill.food_charge || 0) > 0;
  foodEl.textContent = foodOpted ? formatInr(bill.food_charge) : "Not Opted — ₹0";

  const prevDueRow = document.getElementById("line-prev-due-row");
  const prevDueEl = document.getElementById("line-prev-due");
  const prevDue = Number(bill.previous_due || 0);
  if (prevDueRow && prevDueEl) {
    prevDueRow.classList.toggle("is-hidden", prevDue <= 0);
    prevDueEl.textContent = formatInr(prevDue);
  }

  if (receiptBtn) {
    receiptBtn.disabled = !isPaid;
  }

  renderPaymentInfoBox(bill);
  initIcons();
}

function renderBillHistory() {
  const listEl = document.getElementById("history-bills-list");
  const emptyEl = document.getElementById("history-empty");
  const pagBar = document.getElementById("history-pagination");
  const pageInfo = document.getElementById("history-page-info");
  const prevBtn = document.getElementById("history-prev-btn");
  const nextBtn = document.getElementById("history-next-btn");
  if (!listEl || !emptyEl) {
    return;
  }

  if (pagBar && pageInfo && prevBtn && nextBtn) {
    pagBar.classList.toggle("is-hidden", state.historyTotal === 0);
    pageInfo.textContent = `Page ${state.historyPage} of ${state.historyTotalPages} • ${state.historyTotal} bill(s)`;
    prevBtn.disabled = state.historyPage <= 1;
    nextBtn.disabled = state.historyPage >= state.historyTotalPages;
  }

  if (!state.bills.length) {
    listEl.innerHTML = "";
    emptyEl.classList.remove("is-hidden");
    return;
  }

  emptyEl.classList.add("is-hidden");
  listEl.innerHTML = state.bills
    .map((bill) => {
      const status = String(bill.status || "PENDING").toUpperCase();
      const isPaid = status === "PAID";
      const isPendingVerif = status === "PENDING_VERIFICATION";
      const isOverdue = Boolean(bill.is_overdue) && !isPaid && !isPendingVerif;
      const pillClass = isPaid
        ? "status-paid"
        : isPendingVerif
          ? "status-pending"
          : isOverdue
            ? "status-overdue"
            : "status-pending";
      const pillIcon = isPaid
        ? "check-circle-2"
        : isPendingVerif
          ? "hourglass"
          : isOverdue
            ? "alert-triangle"
            : "clock";
      const pillText = isPaid
        ? "PAID"
        : isPendingVerif
          ? "VERIFYING"
          : isOverdue
            ? "OVERDUE"
            : "UNPAID";
      const foodText =
        bill.food_opt_in || Number(bill.food_charge || 0) > 0
          ? `Food ${formatInr(bill.food_charge)}`
          : "No Food (₹0)";
      const upiMeta = bill.utr_number ? ` • UTR ${bill.utr_number}` : "";

      const receiptAction = isPaid
        ? `<button type="button" class="btn-3d btn-secondary-3d btn-sm-3d" data-print-bill-id="${bill.id}">
             <i data-lucide="file-down"></i>
             <span>Receipt</span>
           </button>`
        : "";

      return `
        <article class="history-item-card">
          <div class="history-item-top">
            <div>
              <div class="history-item-month">${escapeHtml(formatMonthLabel(bill.billing_month))}</div>
              <div class="history-item-breakdown tabular-nums">
                Rent ${formatInr(bill.rent)} • Elec ${formatInr(bill.electricity_share)} • Water ${formatInr(bill.water_share)} • ${escapeHtml(foodText)}${escapeHtml(upiMeta)}
              </div>
            </div>
            <span class="status-pill ${pillClass}">
              <i data-lucide="${pillIcon}" class="icon-sm"></i>
              <span>${escapeHtml(pillText)}</span>
            </span>
          </div>
          <div class="history-item-bottom">
            <strong class="currency">${formatInr(bill.total_amount)}</strong>
            ${receiptAction}
          </div>
        </article>
      `;
    })
    .join("");

  initIcons();
}

function renderMyTickets() {
  const listEl = document.getElementById("student-tickets-list");
  const pagBar = document.getElementById("my-tickets-pagination");
  const pageInfo = document.getElementById("my-tickets-page-info");
  const prevBtn = document.getElementById("my-tickets-prev-btn");
  const nextBtn = document.getElementById("my-tickets-next-btn");
  if (!listEl) {
    return;
  }

  if (pagBar && pageInfo && prevBtn && nextBtn) {
    pagBar.classList.toggle("is-hidden", state.ticketTotal === 0);
    pageInfo.textContent = `Page ${state.ticketPage} of ${state.ticketTotalPages} • ${state.ticketTotal} ticket(s)`;
    prevBtn.disabled = state.ticketPage <= 1;
    nextBtn.disabled = state.ticketPage >= state.ticketTotalPages;
  }

  if (!state.tickets.length) {
    listEl.innerHTML = '<p class="form-hint">No maintenance tickets submitted yet.</p>';
    return;
  }

  listEl.innerHTML = state.tickets
    .map((t) => {
      const status = String(t.status || "OPEN").toUpperCase();
      const pillClass =
        status === "RESOLVED" ? "status-paid" : status === "IN_PROGRESS" ? "badge-teal" : "status-pending";
      const adminNoteHtml = t.admin_note
        ? `<div class="audit-diff-line"><strong>Admin Note:</strong> ${escapeHtml(t.admin_note)}</div>`
        : "";

      return `
        <article class="ticket-card">
          <div class="ticket-card-head">
            <div>
              <div class="boarder-cell-name">${escapeHtml(t.title)}</div>
              <div class="boarder-cell-sub">${escapeHtml(t.category)} • Room ${escapeHtml(t.room_no)}</div>
            </div>
            <span class="status-pill ${pillClass}">${escapeHtml(status)}</span>
          </div>
          <p class="boarder-cell-sub">${escapeHtml(t.description)}</p>
          ${adminNoteHtml}
        </article>
      `;
    })
    .join("");
}

async function loadStudentBills(page = state.historyPage) {
  state.historyPage = Math.max(1, page);
  try {
    const data = await fetchStudentBills(state.boarder.id, {
      page: state.historyPage,
      limit: state.historyLimit,
      status: state.historyStatus,
      search: state.historySearch,
    });
    if (data.boarder) {
      state.boarder = data.boarder;
      window.sessionStorage.setItem("sv_boarder", JSON.stringify(data.boarder));
      renderStudentHeader();
    }
    state.currentBill = data.current_bill || null;
    state.bills = data.items || data.bills || [];
    state.historyTotal = Number(data.total ?? state.bills.length);
    state.historyTotalPages = Number(data.total_pages || 1);
    renderCurrentBill();
    renderBillHistory();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function loadMyTickets(page = state.ticketPage) {
  state.ticketPage = Math.max(1, page);
  try {
    const data = await fetchMyTickets({
      page: state.ticketPage,
      limit: state.ticketLimit,
      status: state.ticketStatus,
    });
    state.tickets = data.items || [];
    state.ticketTotal = Number(data.total ?? state.tickets.length);
    state.ticketTotalPages = Number(data.total_pages || 1);
    renderMyTickets();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function bindEvents() {
  document.getElementById("student-logout-btn")?.addEventListener("click", () => {
    clearAllDisplayCaches();
    window.sessionStorage.clear();
    window.location.href = "index.html";
  });

  document.getElementById("toggle-upi-utr-btn")?.addEventListener("click", () => {
    const panel = document.getElementById("upi-utr-panel");
    const btn = document.getElementById("toggle-upi-utr-btn");
    const hidden = panel?.classList.toggle("is-hidden");
    btn?.setAttribute("aria-expanded", String(!hidden));
  });

  document.getElementById("upi-handles-list")?.addEventListener("click", async (event) => {
    const chip = event.target.closest("[data-copy-upi]");
    if (!chip) {
      return;
    }
    const handle = chip.dataset.copyUpi || "";
    try {
      await copyText(handle);
      showToast(`Copied UPI ID: ${handle}`, "success");
    } catch {
      showToast("Could not copy UPI ID.", "error");
    }
  });

  const utrInput = document.getElementById("upi-utr-input");
  const utrCounter = document.getElementById("upi-utr-counter");
  utrInput?.addEventListener("input", () => {
    utrInput.value = utrInput.value.replace(/\D/g, "").slice(0, 12);
    if (utrCounter) {
      utrCounter.textContent = `${utrInput.value.length} / 12`;
    }
  });

  const proofInput = document.getElementById("upi-proof-input");
  const proofPreviewWrap = document.getElementById("upi-proof-preview-wrap");
  const proofPreviewImg = document.getElementById("upi-proof-preview");
  const proofNameEl = document.getElementById("upi-proof-name");
  const proofSizeEl = document.getElementById("upi-proof-size");

  const clearSelectedProof = () => {
    state.selectedProofDataUrl = null;
    if (proofInput) {
      proofInput.value = "";
    }
    proofPreviewWrap?.classList.add("is-hidden");
    proofPreviewImg?.removeAttribute("src");
  };

  const compressProofImage = (file) =>
    new Promise((resolve, reject) => {
      const allowedTypes = ["image/jpeg", "image/png", "image/webp"];
      if (!allowedTypes.includes(file.type)) {
        reject(new Error("Please choose a JPEG, PNG, or WebP screenshot image."));
        return;
      }
      if (file.size > 10 * 1024 * 1024) {
        reject(new Error("Screenshot file is too large (max 10 MB before compression)."));
        return;
      }

      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Could not read selected image file."));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Selected file is not a valid image."));
        img.onload = () => {
          const maxSide = 960;
          let { width, height } = img;
          if (width > maxSide || height > maxSide) {
            const scale = maxSide / Math.max(width, height);
            width = Math.max(1, Math.round(width * scale));
            height = Math.max(1, Math.round(height * scale));
          }
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            reject(new Error("Image compression is unavailable on this browser."));
            return;
          }
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);

          let dataUrl = canvas.toDataURL("image/jpeg", 0.72);
          let approxBytes = Math.ceil(((dataUrl.split(",")[1] || "").length * 3) / 4);
          if (approxBytes > 235 * 1024) {
            dataUrl = canvas.toDataURL("image/jpeg", 0.52);
            approxBytes = Math.ceil(((dataUrl.split(",")[1] || "").length * 3) / 4);
          }
          if (approxBytes > 245 * 1024) {
            reject(new Error("Compressed screenshot is still too large. Please crop it and retry."));
            return;
          }
          resolve({ dataUrl, approxBytes });
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });

  proofInput?.addEventListener("change", async () => {
    const file = proofInput.files?.[0];
    if (!file) {
      clearSelectedProof();
      return;
    }
    try {
      const { dataUrl, approxBytes } = await compressProofImage(file);
      state.selectedProofDataUrl = dataUrl;
      if (proofPreviewImg) {
        proofPreviewImg.src = dataUrl;
      }
      if (proofNameEl) {
        proofNameEl.textContent = file.name || "payment-screenshot.jpg";
      }
      if (proofSizeEl) {
        proofSizeEl.textContent = `${Math.max(1, Math.round(approxBytes / 1024))} KB (compressed)`;
      }
      proofPreviewWrap?.classList.remove("is-hidden");
    } catch (error) {
      clearSelectedProof();
      showToast(error.message, "error");
    }
  });

  document.getElementById("upi-proof-clear-btn")?.addEventListener("click", clearSelectedProof);

  const studentProofModal = document.getElementById("proof-viewer-modal");
  const studentProofImg = document.getElementById("student-proof-img");
  const studentProofMeta = document.getElementById("student-proof-meta");
  const closeStudentProofModal = () => {
    studentProofModal?.classList.remove("is-open");
    studentProofModal?.setAttribute("aria-hidden", "true");
    studentProofImg?.removeAttribute("src");
  };
  document.getElementById("close-student-proof-btn")?.addEventListener("click", closeStudentProofModal);
  studentProofModal?.addEventListener("click", (event) => {
    if (event.target === studentProofModal) {
      closeStudentProofModal();
    }
  });
  document.getElementById("view-my-proof-btn")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    const paymentId = Number(btn.dataset.paymentId || 0);
    if (!paymentId) {
      return;
    }
    btn.disabled = true;
    try {
      const res = state.proofCache.get(paymentId) || (await fetchPaymentProof(paymentId));
      if (res?.proof_image) {
        state.proofCache.set(paymentId, res);
      }
      if (studentProofMeta) {
        studentProofMeta.textContent = `${formatInr(res.amount)} • ${res.payment_app || "UPI"} • UTR ${res.utr_number}`;
      }
      if (studentProofImg) {
        studentProofImg.src = res.proof_image;
      }
      studentProofModal?.classList.add("is-open");
      studentProofModal?.setAttribute("aria-hidden", "false");
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById("student-upi-utr-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.currentBill) {
      return;
    }
    const utr = utrInput?.value.trim() || "";
    if (!/^\d{12}$/.test(utr)) {
      showToast("Please enter an exact 12-digit numeric UTR number.", "error");
      return;
    }
    const payment_app = document.getElementById("upi-app-select")?.value || "PhonePe";
    const paid_to_upi_id = document.getElementById("upi-paid-to-select")?.value || "";
    const student_note = document.getElementById("upi-student-note")?.value.trim() || "";
    const submitBtn = document.getElementById("submit-upi-utr-btn");

    submitBtn.disabled = true;
    try {
      const res = await submitStudentUpiUtr({
        bill_id: state.currentBill.id,
        utr_number: utr,
        payment_app,
        paid_to_upi_id,
        student_note,
        proof_image: state.selectedProofDataUrl || null,
      });
      event.target.reset();
      clearSelectedProof();
      if (utrCounter) {
        utrCounter.textContent = "0 / 12";
      }
      document.getElementById("upi-utr-panel")?.classList.add("is-hidden");
      clearAllDisplayCaches();
      showToast(res.message || "UTR submitted for Admin verification.", "success");
      await loadStudentBills(1);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      submitBtn.disabled = false;
    }
  });

  const downloadBtn = document.getElementById("download-receipt-btn");
  downloadBtn?.addEventListener("click", async () => {
    if (!state.currentBill || String(state.currentBill.status).toUpperCase() !== "PAID") {
      showToast("Receipt is available once your bill is marked PAID.", "warning");
      return;
    }
    downloadBtn.disabled = true;
    try {
      const filename = await printBillReceipt(state.currentBill, state.boarder, state.pgName);
      if (filename) {
        showToast(`Downloaded ${filename}`, "success");
      }
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      downloadBtn.disabled = false;
    }
  });

  const settlementBtn = document.getElementById("download-settlement-btn");
  settlementBtn?.addEventListener("click", async () => {
    if (!state.boarder) {
      return;
    }
    settlementBtn.disabled = true;
    try {
      const res = await fetchBoarderSettlement(state.boarder.id, 0);
      const filename = await downloadSettlementReceiptPdf(res.boarder, res.settlement, state.pgName);
      showToast(`Downloaded ${filename}`, "success");
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      settlementBtn.disabled = false;
    }
  });

  document.getElementById("history-bills-list")?.addEventListener("click", async (event) => {
    const btn = event.target.closest("[data-print-bill-id]");
    if (!btn) {
      return;
    }
    const billId = Number(btn.dataset.printBillId);
    const targetBill = state.bills.find((b) => Number(b.id) === billId);
    if (!targetBill) {
      return;
    }
    btn.disabled = true;
    try {
      const filename = await printBillReceipt(targetBill, state.boarder, state.pgName);
      if (filename) {
        showToast(`Downloaded ${filename}`, "success");
      }
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      btn.disabled = false;
    }
  });

  const debouncedHistorySearch = debounce(() => {
    state.historySearch = document.getElementById("student-history-search")?.value.trim() || "";
    loadStudentBills(1);
  }, 300);

  document.getElementById("student-history-search")?.addEventListener("input", debouncedHistorySearch);
  document.getElementById("student-history-status")?.addEventListener("change", (event) => {
    state.historyStatus = event.target.value || "ALL";
    loadStudentBills(1);
  });
  document.getElementById("history-prev-btn")?.addEventListener("click", () => {
    if (state.historyPage > 1) {
      loadStudentBills(state.historyPage - 1);
    }
  });
  document.getElementById("history-next-btn")?.addEventListener("click", () => {
    if (state.historyPage < state.historyTotalPages) {
      loadStudentBills(state.historyPage + 1);
    }
  });

  document.getElementById("student-ticket-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitBtn = document.getElementById("submit-ticket-btn");
    const category = document.getElementById("ticket-category-select")?.value || "Other";
    const title = document.getElementById("ticket-title-input")?.value.trim() || "";
    const description = document.getElementById("ticket-desc-input")?.value.trim() || "";
    if (!title || !description) {
      return;
    }
    submitBtn.disabled = true;
    try {
      await createTicket({ category, title, description });
      event.target.reset();
      clearAllDisplayCaches();
      showToast("Maintenance ticket submitted.", "success");
      await loadMyTickets(1);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById("my-tickets-status")?.addEventListener("change", (event) => {
    state.ticketStatus = event.target.value || "ALL";
    loadMyTickets(1);
  });
  document.getElementById("my-tickets-prev-btn")?.addEventListener("click", () => {
    if (state.ticketPage > 1) {
      loadMyTickets(state.ticketPage - 1);
    }
  });
  document.getElementById("my-tickets-next-btn")?.addEventListener("click", () => {
    if (state.ticketPage < state.ticketTotalPages) {
      loadMyTickets(state.ticketPage + 1);
    }
  });

  const pinModal = document.getElementById("change-pin-modal");
  const closePinModal = () => {
    pinModal?.classList.remove("is-open");
    pinModal?.setAttribute("aria-hidden", "true");
  };

  document.getElementById("open-change-pin-btn")?.addEventListener("click", () => {
    document.getElementById("change-pin-form")?.reset();
    pinModal?.classList.add("is-open");
    pinModal?.setAttribute("aria-hidden", "false");
  });
  document.getElementById("close-change-pin-btn")?.addEventListener("click", closePinModal);
  pinModal?.addEventListener("click", (event) => {
    if (event.target === pinModal) {
      closePinModal();
    }
  });

  ["current-pin-input", "new-pin-input", "confirm-pin-input"].forEach((id) => {
    document.getElementById(id)?.addEventListener("input", (event) => {
      event.target.value = event.target.value.replace(/\D/g, "");
    });
  });

  document.getElementById("change-pin-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const currentPin = document.getElementById("current-pin-input").value.trim();
    const newPin = document.getElementById("new-pin-input").value.trim();
    const confirmPin = document.getElementById("confirm-pin-input").value.trim();

    if (!/^\d{4}$/.test(currentPin) || !/^\d{4}$/.test(newPin)) {
      showToast("Both current and new PIN must be 4 digits.", "error");
      return;
    }
    if (newPin !== confirmPin) {
      showToast("New PIN and Confirm PIN do not match.", "error");
      return;
    }

    try {
      const res = await changeStudentPin(currentPin, newPin);
      clearAllDisplayCaches();
      showToast(res.message || "PIN updated!", "success");
      closePinModal();
    } catch (error) {
      showToast(error.message, "error");
    }
  });
}

function applyStudentBootstrapPayload(data) {
  if (!data) {
    return;
  }
  if (data.config?.PG_NAME) {
    state.pgName = data.config.PG_NAME;
  }
  if (data.payments_config) {
    state.enableUpiUtr = Boolean(data.payments_config.enable_upi_utr);
    state.upiIds = Array.isArray(data.payments_config.upi_ids) ? data.payments_config.upi_ids : [];
    state.upiName = data.payments_config.upi_name || "Santi Villa PG";
    state.upiAccountName = data.payments_config.upi_account_name || "";
  }
  if (data.boarder) {
    state.boarder = data.boarder;
    window.sessionStorage.setItem("sv_boarder", JSON.stringify(data.boarder));
  }
  state.currentBill = data.current_bill || null;
  state.bills = data.items || data.bills || [];
  state.historyTotal = Number(data.total ?? state.bills.length);
  state.historyTotalPages = Number(data.total_pages || 1);

  if (data.tickets) {
    state.tickets = data.tickets.items || [];
    state.ticketTotal = Number(data.tickets.total ?? state.tickets.length);
    state.ticketTotalPages = Number(data.tickets.total_pages || 1);
  }

  renderStudentHeader();
  renderUpiConfigUi();
  renderCurrentBill();
  renderBillHistory();
  renderMyTickets();
}

function setStudentSkeletonLoading(isLoading) {
  ["current-bill-month", "current-bill-total", "line-rent", "line-electricity", "line-water", "line-food"].forEach(
    (id) => {
      document.getElementById(id)?.classList.toggle("is-loading-skeleton", isLoading);
    }
  );
  const historyList = document.getElementById("history-bills-list");
  if (!historyList || !isLoading) {
    return;
  }
  document.getElementById("history-empty")?.classList.add("is-hidden");
  historyList.innerHTML = Array.from({ length: 3 })
    .map(() => '<div class="skeleton-card" aria-hidden="true"></div>')
    .join("");
}

function showStudentLoadError(message) {
  const banner = document.getElementById("student-load-error");
  const msgEl = document.getElementById("student-load-error-msg");
  if (msgEl && message) {
    msgEl.textContent = message;
  }
  banner?.classList.remove("is-hidden");
}

function hideStudentLoadError() {
  document.getElementById("student-load-error")?.classList.add("is-hidden");
}

async function fetchInitialStudentData(sessionBoarder, hasCachedData) {
  const syncBadge = document.getElementById("student-sync-badge");
  hideStudentLoadError();
  if (!hasCachedData) {
    setStudentSkeletonLoading(true);
  }
  syncBadge?.classList.remove("is-hidden");

  try {
    const fresh = await fetchStudentBootstrap({
      page: state.historyPage,
      limit: state.historyLimit,
      status: state.historyStatus,
      search: state.historySearch,
      ticket_page: state.ticketPage,
      ticket_status: state.ticketStatus,
    });
    setStudentSkeletonLoading(false);
    applyStudentBootstrapPayload(fresh);
    writeDisplayCache("student", sessionBoarder.id, "portal", fresh);
  } catch (error) {
    // Fallback cleanly to individual endpoints if server bootstrap isn't available yet
    try {
      const [config, payCfg] = await Promise.all([fetchConfig(), fetchPaymentsConfig()]);
      if (config.PG_NAME) {
        state.pgName = config.PG_NAME;
      }
      state.enableUpiUtr = Boolean(payCfg.enable_upi_utr);
      state.upiIds = Array.isArray(payCfg.upi_ids) ? payCfg.upi_ids : [];
      state.upiName = payCfg.upi_name || "Santi Villa PG";
      state.upiAccountName = payCfg.upi_account_name || "";
      renderStudentHeader();
      renderUpiConfigUi();
      await Promise.all([loadStudentBills(1), loadMyTickets(1)]);
      setStudentSkeletonLoading(false);
    } catch (fallbackErr) {
      setStudentSkeletonLoading(false);
      if (!hasCachedData) {
        const monthEl = document.getElementById("current-bill-month");
        if (monthEl) {
          monthEl.textContent = "Unavailable";
        }
        const historyList = document.getElementById("history-bills-list");
        if (historyList) {
          historyList.innerHTML = "";
        }
        showStudentLoadError(error.message || fallbackErr.message);
      }
      showToast(error.message || fallbackErr.message, "error");
    }
  } finally {
    syncBadge?.classList.add("is-hidden");
  }
}

async function initStudentPortal() {
  const sessionBoarder = getStudentSession();
  if (!sessionBoarder) {
    return;
  }
  state.boarder = sessionBoarder;

  initIcons();
  initTiltEffects();
  initPwaInstall();
  renderStudentHeader();
  bindEvents();
  document.getElementById("student-retry-btn")?.addEventListener("click", () => {
    fetchInitialStudentData(sessionBoarder, false);
  });

  const cached = readDisplayCache("student", sessionBoarder.id, "portal");
  const hasCached = Boolean(cached?.data);
  if (hasCached) {
    applyStudentBootstrapPayload(cached.data);
  }
  await fetchInitialStudentData(sessionBoarder, hasCached);
}

document.addEventListener("DOMContentLoaded", initStudentPortal);

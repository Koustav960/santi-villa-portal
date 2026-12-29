// Powers the mobile-first Student Portal with live bills, Change PIN, PWA install, and PDF receipts.
// Fetches config and boarder bills via js/api/*.js without any hardcoded dummy records.
import { changeStudentPin, fetchConfig } from "../api/authApi.js";
import { fetchStudentBills, submitBillUtr } from "../api/billApi.js";
import { initIcons, initPwaInstall, initTiltEffects, showToast } from "./effects3d.js";
import { printBillReceipt } from "./receiptPdf.js";

const state = {
  pgName: "Santi Villa",
  enableOnlinePayment: false,
  upiId: "",
  upiPayeeName: "Santi Villa",
  boarder: null,
  currentBill: null,
  bills: [],
};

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

function renderPaymentInfoBox(bill) {
  const cashBox = document.getElementById("cash-payment-box");
  const upiBox = document.getElementById("upi-payment-container");
  if (!cashBox || !upiBox) {
    return;
  }

  const isPaid = bill && String(bill.status).toUpperCase() === "PAID";
  if (state.enableOnlinePayment && !isPaid) {
    cashBox.classList.add("is-hidden");
    upiBox.classList.remove("is-hidden");
    const infoEl = document.getElementById("upi-payee-info");
    if (infoEl && state.upiId) {
      infoEl.textContent = `Pay ${formatInr(bill?.total_amount || 0)} to UPI ID: ${state.upiId} and enter UTR below.`;
    }
    return;
  }

  upiBox.classList.add("is-hidden");
  cashBox.classList.remove("is-hidden");
  cashBox.classList.toggle("is-settled", Boolean(isPaid));

  const titleEl = document.getElementById("cash-payment-title");
  const descEl = document.getElementById("cash-payment-desc");
  if (isPaid) {
    titleEl.textContent = `Paid via ${bill.payment_mode || "CASH"}`;
    descEl.textContent = "Your bill for this month is settled. You can download your official PDF receipt below.";
  } else {
    titleEl.textContent = "Cash Payment Instructions";
    descEl.textContent =
      "Pay cash directly to Admin to mark your bill as Paid. Online UPI payment will be enabled in a future update.";
  }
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

  const isPaid = String(bill.status).toUpperCase() === "PAID";
  const isOverdue = Boolean(bill.is_overdue) && !isPaid;

  document.getElementById("current-bill-month").textContent = formatMonthLabel(bill.billing_month);
  document.getElementById("current-bill-total").textContent = formatInr(bill.total_amount);

  const badgeEl = document.getElementById("current-bill-status");
  if (badgeEl) {
    if (isPaid) {
      badgeEl.className = "status-pill status-paid";
      badgeEl.innerHTML = '<i data-lucide="check-circle-2" class="icon-sm"></i><span>PAID</span>';
    } else if (isOverdue) {
      badgeEl.className = "status-pill status-overdue";
      badgeEl.innerHTML = '<i data-lucide="alert-triangle" class="icon-sm"></i><span>OVERDUE</span>';
    } else {
      badgeEl.className = "status-pill status-pending";
      badgeEl.innerHTML = '<i data-lucide="clock" class="icon-sm"></i><span>PENDING</span>';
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
  if (!listEl || !emptyEl) {
    return;
  }

  const pastBills = state.bills.length > 1 ? state.bills.slice(1) : [];
  if (!pastBills.length) {
    listEl.innerHTML = "";
    emptyEl.classList.remove("is-hidden");
    return;
  }

  emptyEl.classList.add("is-hidden");
  listEl.innerHTML = pastBills
    .map((bill) => {
      const isPaid = String(bill.status).toUpperCase() === "PAID";
      const isOverdue = Boolean(bill.is_overdue) && !isPaid;
      const pillClass = isPaid ? "status-paid" : isOverdue ? "status-overdue" : "status-pending";
      const pillIcon = isPaid ? "check-circle-2" : isOverdue ? "alert-triangle" : "clock";
      const pillText = isPaid ? "PAID" : isOverdue ? "OVERDUE" : "PENDING";
      const foodText =
        bill.food_opt_in || Number(bill.food_charge || 0) > 0
          ? `Food ${formatInr(bill.food_charge)}`
          : "No Food (₹0)";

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
                Rent ${formatInr(bill.rent)} • Elec ${formatInr(bill.electricity_share)} • Water ${formatInr(bill.water_share)} • ${escapeHtml(foodText)}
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

function bindEvents() {
  document.getElementById("student-logout-btn")?.addEventListener("click", () => {
    window.sessionStorage.clear();
    window.location.href = "index.html";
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
      showToast(res.message || "PIN updated!", "success");
      closePinModal();
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  document.getElementById("student-utr-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.currentBill) {
      return;
    }
    const utr = document.getElementById("student-utr-input")?.value.trim() || "";
    try {
      await submitBillUtr(state.currentBill.id, utr);
      showToast("UTR submitted for Admin verification.", "success");
    } catch (error) {
      showToast(error.message, "error");
    }
  });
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

  try {
    const config = await fetchConfig();
    if (config.PG_NAME) {
      state.pgName = config.PG_NAME;
    }
    state.enableOnlinePayment = Boolean(config.ENABLE_ONLINE_PAYMENT);
    state.upiId = config.UPI_ID || "";
    state.upiPayeeName = config.UPI_PAYEE_NAME || "Santi Villa";
    renderStudentHeader();
  } catch {
    state.enableOnlinePayment = false;
  }

  try {
    const data = await fetchStudentBills(sessionBoarder.id);
    if (data.boarder) {
      state.boarder = data.boarder;
      window.sessionStorage.setItem("sv_boarder", JSON.stringify(data.boarder));
      renderStudentHeader();
    }
    state.currentBill = data.current_bill || null;
    state.bills = data.bills || [];
    renderCurrentBill();
    renderBillHistory();
  } catch (error) {
    showToast(error.message, "error");
  }
}

document.addEventListener("DOMContentLoaded", initStudentPortal);

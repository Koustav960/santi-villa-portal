// Manages Admin Dashboard rendering, WhatsApp smart-paste, expenses, CSV export, and modals.
// Fetches all live data via js/api/*.js and reuses PWA/3D helpers from effects3d.js.
import { fetchConfig } from "../api/authApi.js";
import { fetchAuditLogs } from "../api/auditApi.js";
import {
  createBoarder,
  deactivateBoarder,
  fetchBoarders,
  fetchBoarderSettlement,
  fetchRooms,
  moveoutBoarder,
  updateBoarder,
} from "../api/boarderApi.js";
import {
  approveUpiPayment,
  createExpense,
  deleteExpense,
  exportMonthlyCsv,
  fetchAdminBootstrap,
  fetchExpenses,
  fetchGroupSummary,
  fetchMonthlyBills,
  fetchPaymentProof,
  fetchPaymentsConfig,
  fetchPendingUpiPayments,
  generateMonthlyBills,
  markBillPaid,
  markBillPending,
  rejectUpiPayment,
} from "../api/billApi.js";
import { clearAllDisplayCaches, readDisplayCache, writeDisplayCache } from "../api/cacheHelper.js";
import { fetchAdminTickets, updateAdminTicket } from "../api/ticketApi.js";
import { initIcons, initPwaInstall, initTiltEffects, showToast } from "./effects3d.js";
import { downloadSettlementReceiptPdf } from "./receiptPdf.js";

function toTitleCase(value) {
  return String(value ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(" ");
}

function debounce(fn, delayMs = 300) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delayMs);
  };
}

function getPreviousCompletedDate() {
  const now = new Date();
  let year = now.getFullYear();
  let month = now.getMonth(); // 0-indexed current month -> subtracting 1 gives previous month
  if (month === 0) {
    month = 12;
    year -= 1;
  }
  return { year, month };
}

function getDefaultBillingMonth() {
  const { year, month } = getPreviousCompletedDate();
  return `${year}-${String(month).padStart(2, "0")}`;
}

function getAllowedBillingMonths(count = 12) {
  let { year, month } = getPreviousCompletedDate();
  const options = [];
  for (let i = 0; i < count; i += 1) {
    const value = `${year}-${String(month).padStart(2, "0")}`;
    const label = new Date(year, month - 1, 1).toLocaleDateString("en-IN", {
      month: "long",
      year: "numeric",
    });
    options.push({ value, label });
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }
  return options;
}

function populateBillingMonthSelects() {
  const months = getAllowedBillingMonths(12);
  ["top-month-input", "gen-month-input"].forEach((id) => {
    const select = document.getElementById(id);
    if (!select) {
      return;
    }
    select.innerHTML = "";
    months.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = m.value;
      opt.textContent = m.label;
      select.appendChild(opt);
    });
    if (months.some((m) => m.value === state.selectedMonth)) {
      select.value = state.selectedMonth;
    }
  });
}

const state = {
  pgName: "Santi Villa",
  rooms: [],
  boarders: [],
  allBoarders: [],
  bills: [],
  monthAllBills: [],
  expenses: [],
  summary: {
    total_due: 0,
    collected: 0,
    collected_cash: 0,
    collected_upi: 0,
    pending: 0,
    pending_verification_count: 0,
    food_opt_in_count: 0,
    overdue_count: 0,
    total_expenses: 0,
    net_profit: 0,
    total_bills: 0,
  },
  selectedMonth: getDefaultBillingMonth(),
  ledgerPage: 1,
  ledgerLimit: 20,
  ledgerTotal: 0,
  ledgerTotalPages: 1,
  pendingUpiItems: [],
  pendingUpiPage: 1,
  pendingUpiLimit: 20,
  pendingUpiTotal: 0,
  pendingUpiTotalPages: 1,
  proofCache: new Map(),
  activeMarkPaidBillId: null,
  activeMarkPaidMode: "CASH",
  activeRejectPaymentId: null,
  enableUpiUtr: true,
  upiIds: [],
  auditItems: [],
  auditPage: 1,
  auditLimit: 20,
  auditTotal: 0,
  auditTotalPages: 1,
  tickets: [],
  ticketPage: 1,
  ticketLimit: 20,
  ticketTotal: 0,
  ticketTotalPages: 1,
  moveoutBoarder: null,
  moveoutSettlement: null,
  includeMovedOutInModal: false,
  enableOnlinePayment: false,
  editingBoarderId: null,
  activeUtilityFloor: "Ground Floor",
  onlyOccupiedRooms: false,
  boarderModalSearch: "",
  openTicketsCount: 0,
  sentBillIds: new Set(),
  lastGroupSummaryText: "",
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

function ensureAdminSession() {
  const role = window.sessionStorage.getItem("sv_role");
  const token = window.sessionStorage.getItem("sv_token");
  if (role !== "admin" || !token) {
    window.sessionStorage.clear();
    window.location.href = "index.html";
    return false;
  }
  return true;
}

function renderKpis() {
  const {
    total_due,
    collected,
    collected_cash,
    collected_upi,
    pending,
    food_opt_in_count,
    overdue_count,
    total_expenses,
    net_profit,
    total_bills,
  } = state.summary;

  document.getElementById("kpi-total-due").textContent = formatInr(total_due);
  document.getElementById("kpi-collected").textContent = formatInr(collected);
  document.getElementById("kpi-collected-cash").textContent = formatInr(collected_cash || 0);
  document.getElementById("kpi-collected-upi").textContent = formatInr(collected_upi || 0);
  document.getElementById("kpi-pending").textContent = formatInr(pending);
  document.getElementById("kpi-pending-meta").textContent =
    overdue_count > 0 ? `${overdue_count} overdue bill(s)` : "Awaiting student payment";
  document.getElementById("kpi-food-count").textContent = String(food_opt_in_count || 0);
  document.getElementById("kpi-food-meta").textContent =
    total_bills > 0 ? `Out of ${total_bills} billed student(s)` : "No bills generated for month";
  document.getElementById("kpi-expenses").textContent = formatInr(total_expenses);
  document.getElementById("kpi-net-profit").textContent = formatInr(net_profit);
}

function renderRoomFilterOptions() {
  const filterRoom = document.getElementById("filter-room");
  const filterFloor = document.getElementById("filter-floor")?.value || "ALL";
  if (!filterRoom) {
    return;
  }
  const previous = filterRoom.value;
  filterRoom.innerHTML = '<option value="ALL">All Rooms</option>';
  state.rooms
    .filter((room) => filterFloor === "ALL" || room.floor === filterFloor)
    .forEach((room) => {
      const opt = document.createElement("option");
      opt.value = String(room.room_no);
      opt.textContent = `Room ${room.room_no} (${room.floor === "1st Floor" ? "1st" : "GF"})`;
      filterRoom.appendChild(opt);
    });
  if ([...filterRoom.options].some((o) => o.value === previous)) {
    filterRoom.value = previous;
  }
}

function applyUtilityFloorVisibility() {
  const rows = document.querySelectorAll("#utility-rooms-list .utility-room-row");
  rows.forEach((row) => {
    const floorMatch =
      state.activeUtilityFloor === "ALL" || row.dataset.floor === state.activeUtilityFloor;
    const occupiedMatch = !state.onlyOccupiedRooms || !row.classList.contains("is-vacant");
    row.classList.toggle("is-hidden", !(floorMatch && occupiedMatch));
  });
}

function renderRoomUtilityInputs() {
  const container = document.getElementById("utility-rooms-list");
  if (!container) {
    return;
  }

  if (!state.rooms.length) {
    container.innerHTML = '<p class="form-hint">No rooms returned by backend.</p>';
    return;
  }

  container.innerHTML = state.rooms
    .map((room) => {
      const count = Number(room.active_boarder_count || 0);
      const maxBeds = Number(room.max_beds || 3);
      const isVacant = count === 0;
      const isFull = count >= maxBeds;
      const badgeClass = isVacant ? "status-neutral" : isFull ? "badge-emerald" : "badge-teal";
      const badgeLabel = isVacant ? `0/${maxBeds} Vacant` : `${count}/${maxBeds} Beds`;
      const roomBoarders = state.boarders.filter((b) => Number(b.room_id) === Number(room.id));

      const customSplitBtn =
        roomBoarders.length > 1
          ? `<button type="button" class="custom-split-toggle" data-toggle-split="${room.id}">Custom Split</button>`
          : "";

      const saveRoomBtn = !isVacant
        ? `<button type="button" class="btn-3d btn-secondary-3d btn-xs-3d" data-save-room="${room.id}" title="Save only this room">
             <i data-lucide="save"></i>
             <span>Save</span>
           </button>`
        : "";

      const customSplitRows =
        roomBoarders.length > 1
          ? `<div class="custom-split-box is-hidden" id="custom-split-${room.id}">
               <div class="mini-label">Optional per-boarder overrides (leave blank to auto-split)</div>
               ${roomBoarders
                 .map(
                   (b) => `
                 <div class="custom-split-row" data-boarder-id="${b.id}">
                   <span class="custom-split-name" title="${escapeHtml(b.name)}">${escapeHtml(b.name)}</span>
                   <input type="number" min="0" step="1" placeholder="Elec ₹" class="form-input form-input-sm tabular-nums" data-override="electricity_share">
                   <input type="number" min="0" step="1" placeholder="Water ₹" class="form-input form-input-sm tabular-nums" data-override="water_share">
                 </div>
               `
                 )
                 .join("")}
             </div>`
          : "";

      return `
        <div class="utility-room-row ${isVacant ? "is-vacant" : ""}" data-room-id="${room.id}" data-room-no="${escapeHtml(room.room_no)}" data-floor="${escapeHtml(room.floor || "Ground Floor")}">
          <div class="utility-room-head">
            <div>
              <span class="utility-room-title">Room ${escapeHtml(room.room_no)}</span>
              <span class="boarder-cell-sub"> • ${escapeHtml(room.floor || "Ground Floor")}</span>
            </div>
            <div class="row-actions">
              <span class="status-pill is-hidden" data-room-bill-status></span>
              <span class="status-pill ${badgeClass}">${escapeHtml(badgeLabel)}</span>
            </div>
          </div>
          <div class="utility-inputs-grid">
            <label class="mini-field">
              <span class="mini-label">Electricity (₹)</span>
              <input
                type="number"
                min="0"
                step="1"
                value=""
                placeholder="0"
                class="form-input form-input-sm tabular-nums"
                data-utility="electricity"
                ${isVacant ? "disabled" : ""}
              >
            </label>
            <label class="mini-field">
              <span class="mini-label">Water (₹)</span>
              <input
                type="number"
                min="0"
                step="1"
                value=""
                placeholder="0"
                class="form-input form-input-sm tabular-nums"
                data-utility="water"
                ${isVacant ? "disabled" : ""}
              >
            </label>
          </div>
          ${!isVacant ? `<div class="utility-room-footer">${customSplitBtn || "<span></span>"}${saveRoomBtn}</div>` : ""}
          ${customSplitRows}
        </div>
      `;
    })
    .join("");

  applyUtilityFloorVisibility();
  syncRoomUtilityInputsFromBills();
  initIcons();
}

function syncRoomUtilityInputsFromBills() {
  const sourceBills = state.monthAllBills.length ? state.monthAllBills : state.bills;
  const foodRateInput = document.getElementById("food-rate-input");
  const sampleFoodBill = sourceBills.find((b) => b.food_opt_in && Number(b.food_charge || 0) > 0);
  if (foodRateInput && sampleFoodBill) {
    foodRateInput.value = String(Number(sampleFoodBill.food_charge));
  }
  state.savedFoodRate = foodRateInput ? String(foodRateInput.value) : "3000";

  const rows = document.querySelectorAll("#utility-rooms-list .utility-room-row");
  rows.forEach((row) => {
    if (row.classList.contains("is-vacant")) {
      return;
    }
    const roomNo = String(row.dataset.roomNo || "");
    const roomBills = sourceBills.filter((b) => String(b.room_no || "") === roomNo);
    const elecInput = row.querySelector('[data-utility="electricity"]');
    const waterInput = row.querySelector('[data-utility="water"]');
    const statusPill = row.querySelector("[data-room-bill-status]");
    const saveBtn = row.querySelector("[data-save-room]");

    if (roomBills.length > 0) {
      const totalElec = Math.round(roomBills.reduce((s, b) => s + Number(b.electricity_share || 0), 0) * 100) / 100;
      const totalWater = Math.round(roomBills.reduce((s, b) => s + Number(b.water_share || 0), 0) * 100) / 100;
      const paidCount = roomBills.filter((b) => String(b.status).toUpperCase() === "PAID").length;
      const allPaid = paidCount === roomBills.length;

      if (elecInput) {
        elecInput.value = String(totalElec);
        elecInput.disabled = allPaid;
        elecInput.readOnly = allPaid;
      }
      if (waterInput) {
        waterInput.value = String(totalWater);
        waterInput.disabled = allPaid;
        waterInput.readOnly = allPaid;
      }

      row.dataset.hasSavedBills = "true";
      row.dataset.allPaid = allPaid ? "true" : "false";
      row.dataset.initialElec = String(totalElec);
      row.dataset.initialWater = String(totalWater);
      row.classList.toggle("is-paid-locked", allPaid);

      const elecSet = new Set(roomBills.map((b) => Number(b.electricity_share || 0)));
      const waterSet = new Set(roomBills.map((b) => Number(b.water_share || 0)));
      const hasCustomElec = roomBills.length > 1 && elecSet.size > 1;
      const hasCustomWater = roomBills.length > 1 && waterSet.size > 1;

      row.querySelectorAll(".custom-split-row").forEach((splitRow) => {
        const bId = Number(splitRow.dataset.boarderId);
        const matchBill = roomBills.find((b) => Number(b.boarder_id) === bId);
        const isBoarderPaid = matchBill && String(matchBill.status).toUpperCase() === "PAID";
        const eOverride = splitRow.querySelector('[data-override="electricity_share"]');
        const wOverride = splitRow.querySelector('[data-override="water_share"]');
        if (eOverride) {
          const val = matchBill && hasCustomElec ? String(Number(matchBill.electricity_share || 0)) : "";
          eOverride.value = val;
          eOverride.dataset.initialOverride = val;
          eOverride.disabled = Boolean(allPaid || isBoarderPaid);
        }
        if (wOverride) {
          const val = matchBill && hasCustomWater ? String(Number(matchBill.water_share || 0)) : "";
          wOverride.value = val;
          wOverride.dataset.initialOverride = val;
          wOverride.disabled = Boolean(allPaid || isBoarderPaid);
        }
      });

      if (statusPill) {
        statusPill.classList.remove("is-hidden");
        if (allPaid) {
          statusPill.className = "status-pill status-paid";
          statusPill.textContent = "Paid Locked";
        } else if (paidCount > 0) {
          statusPill.className = "status-pill status-pending";
          statusPill.textContent = `${paidCount}/${roomBills.length} Paid`;
        } else {
          statusPill.className = "status-pill badge-teal";
          statusPill.textContent = "Saved";
        }
      }
      if (saveBtn) {
        saveBtn.classList.toggle("is-hidden", allPaid);
        const lbl = saveBtn.querySelector("span");
        if (lbl) {
          lbl.textContent = "Update";
        }
      }
    } else {
      if (elecInput) {
        elecInput.value = "";
        elecInput.disabled = false;
        elecInput.readOnly = false;
      }
      if (waterInput) {
        waterInput.value = "";
        waterInput.disabled = false;
        waterInput.readOnly = false;
      }
      row.dataset.hasSavedBills = "false";
      row.dataset.allPaid = "false";
      row.dataset.initialElec = "";
      row.dataset.initialWater = "";
      row.classList.remove("is-paid-locked");

      row.querySelectorAll(".custom-split-row input").forEach((inp) => {
        inp.value = "";
        inp.dataset.initialOverride = "";
        inp.disabled = false;
      });
      if (statusPill) {
        statusPill.className = "status-pill is-hidden";
        statusPill.textContent = "";
      }
      if (saveBtn) {
        saveBtn.classList.remove("is-hidden");
        const lbl = saveBtn.querySelector("span");
        if (lbl) {
          lbl.textContent = "Save";
        }
      }
    }
  });
}

function extractRoomUtilityPayload(row) {
  const roomId = Number(row.dataset.roomId);
  const rawElec = row.querySelector('[data-utility="electricity"]')?.value.trim() ?? "";
  const rawWater = row.querySelector('[data-utility="water"]')?.value.trim() ?? "";
  const elec = rawElec === "" ? 0 : Number(rawElec);
  const water = rawWater === "" ? 0 : Number(rawWater);

  const customOverrides = {};
  let hasOverrideChange = false;
  let hasAnyOverride = false;
  row.querySelectorAll(".custom-split-row").forEach((splitRow) => {
    const bId = splitRow.dataset.boarderId;
    const eInput = splitRow.querySelector('[data-override="electricity_share"]');
    const wInput = splitRow.querySelector('[data-override="water_share"]');
    const eVal = eInput?.value.trim() ?? "";
    const wVal = wInput?.value.trim() ?? "";
    const entry = {};
    if (eVal !== "") {
      entry.electricity_share = Number(eVal);
      hasAnyOverride = true;
    }
    if (wVal !== "") {
      entry.water_share = Number(wVal);
      hasAnyOverride = true;
    }
    if (eVal !== (eInput?.dataset.initialOverride ?? "") || wVal !== (wInput?.dataset.initialOverride ?? "")) {
      hasOverrideChange = true;
    }
    if (Object.keys(entry).length > 0) {
      customOverrides[bId] = entry;
    }
  });

  const roomEntry = {
    room_id: roomId,
    room_electricity: elec,
    room_water: water,
  };
  if (Object.keys(customOverrides).length > 0) {
    roomEntry.custom_overrides = customOverrides;
  }

  return {
    roomEntry,
    rawElec,
    rawWater,
    hasAnyOverride,
    hasOverrideChange,
  };
}

function getLedgerFilterParams() {
  return {
    search: (document.getElementById("filter-search")?.value || "").trim(),
    floor: document.getElementById("filter-floor")?.value || "ALL",
    room: document.getElementById("filter-room")?.value || "ALL",
    status: document.getElementById("filter-status")?.value || "ALL",
    food: document.getElementById("filter-food")?.value || "ALL",
  };
}

function renderLedgerTable() {
  const tbody = document.getElementById("ledger-tbody");
  const emptyBox = document.getElementById("ledger-empty");
  const tableWrap = document.getElementById("ledger-table-wrap");
  const countEl = document.getElementById("ledger-count-label");
  const pagBar = document.getElementById("ledger-pagination");
  const pageInfo = document.getElementById("ledger-page-info");
  const prevBtn = document.getElementById("ledger-prev-btn");
  const nextBtn = document.getElementById("ledger-next-btn");
  if (!tbody || !emptyBox || !tableWrap) {
    return;
  }

  const rows = state.bills;
  if (countEl) {
    countEl.textContent = `Showing ${rows.length} of ${state.ledgerTotal} matching bill(s) for ${state.selectedMonth}`;
  }
  if (pagBar && pageInfo && prevBtn && nextBtn) {
    pagBar.classList.toggle("is-hidden", state.ledgerTotal === 0);
    pageInfo.textContent = `Page ${state.ledgerPage} of ${state.ledgerTotalPages} • ${state.ledgerTotal} total`;
    prevBtn.disabled = state.ledgerPage <= 1;
    nextBtn.disabled = state.ledgerPage >= state.ledgerTotalPages;
  }

  if (!rows.length) {
    tbody.innerHTML = "";
    tableWrap.classList.add("is-hidden");
    emptyBox.classList.remove("is-hidden");
    return;
  }

  tableWrap.classList.remove("is-hidden");
  emptyBox.classList.add("is-hidden");

  tbody.innerHTML = rows
    .map((bill) => {
      const rawStatus = String(bill.status).toUpperCase();
      const isPaid = rawStatus === "PAID";
      const isPendingVerif = rawStatus === "PENDING_VERIFICATION";
      const isOverdue = Boolean(bill.is_overdue) && !isPaid && !isPendingVerif;
      const prevDue = Number(bill.previous_due || 0);

      const foodCell = bill.food_opt_in
        ? `<span class="tabular-nums">${formatInr(bill.food_charge)}</span>`
        : `<span class="status-pill status-neutral tabular-nums">₹0 Off</span>`;

      const statusBadge = isPaid
        ? `<span class="status-pill status-paid"><i data-lucide="check-circle-2" class="icon-sm"></i><span>PAID</span></span>`
        : isPendingVerif
          ? `<span class="status-pill status-pending"><i data-lucide="hourglass" class="icon-sm"></i><span>VERIFYING</span></span>`
          : isOverdue
            ? `<span class="status-pill status-overdue"><i data-lucide="alert-triangle" class="icon-sm"></i><span>OVERDUE</span></span>`
            : `<span class="status-pill status-pending"><i data-lucide="clock" class="icon-sm"></i><span>UNPAID</span></span>`;

      const totalSub = prevDue > 0 ? `<div class="boarder-cell-sub tabular-nums">+${formatInr(prevDue)} prev due</div>` : "";
      const utrDisplay = bill.utr_number || bill.transaction_ref || "";
      const utrSub = utrDisplay
        ? `<div class="boarder-cell-sub tabular-nums">${isPaid ? "UPI" : "Submitted"} UTR: ${escapeHtml(utrDisplay)}</div>`
        : "";

      const canUndo = isPaid && Boolean(bill.can_undo) && Number(bill.undo_seconds_left || 0) > 0;
      const markPaidBtn = isPaid
        ? canUndo
          ? `<button type="button" class="btn-3d btn-amber-3d btn-xs-3d" data-action="mark-pending" data-bill-id="${bill.id}" title="Mistaken click? Undo within 15 minutes">
               <i data-lucide="rotate-ccw"></i>
               <span>Undo</span>
             </button>`
          : `<button type="button" class="btn-3d btn-secondary-3d btn-xs-3d" disabled title="Locked after 15 minutes">
               <i data-lucide="check"></i>
               <span>Paid</span>
             </button>`
        : `<button type="button" class="btn-3d btn-emerald-3d btn-xs-3d" data-action="mark-paid" data-bill-id="${bill.id}">
             <i data-lucide="banknote"></i>
             <span>${isPendingVerif ? "Settle Cash" : "Mark Paid"}</span>
           </button>`;

      const whatsappBtn = bill.whatsapp_link
        ? `<a href="${escapeHtml(bill.whatsapp_link)}" target="_blank" rel="noopener noreferrer" class="btn-3d btn-whatsapp-3d btn-xs-3d" title="Send itemized bill via WhatsApp">
             <i data-lucide="message-circle"></i>
             <span>WhatsApp</span>
           </a>`
        : "";

      return `
        <tr>
          <td data-label="Room"><span class="status-pill badge-teal">Room ${escapeHtml(bill.room_no)}</span></td>
          <td data-label="Student">
            <div class="boarder-cell-name">${escapeHtml(toTitleCase(bill.boarder_name))}</div>
            <div class="boarder-cell-sub tabular-nums">+91 ${escapeHtml(bill.boarder_phone)}</div>
            ${utrSub}
          </td>
          <td data-label="Rent" class="num-col tabular-nums">${formatInr(bill.rent)}</td>
          <td data-label="Electricity" class="num-col tabular-nums">${formatInr(bill.electricity_share)}</td>
          <td data-label="Water" class="num-col tabular-nums">${formatInr(bill.water_share)}</td>
          <td data-label="Food" class="num-col">${foodCell}</td>
          <td data-label="Total" class="num-col tabular-nums"><span class="total-amount-pill">${formatInr(bill.total_amount)}</span>${totalSub}</td>
          <td data-label="Status">${statusBadge}</td>
          <td class="actions-cell">
            <div class="row-actions">
              ${markPaidBtn}
              ${whatsappBtn}
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  initIcons();
}

async function loadMonthlyLedger(month, page = 1) {
  const monthChanged = month !== state.selectedMonth;
  state.selectedMonth = month;
  state.ledgerPage = Math.max(1, page);
  const topMonth = document.getElementById("top-month-input");
  const genMonth = document.getElementById("gen-month-input");
  if (topMonth && topMonth.value !== month) {
    topMonth.value = month;
  }
  if (genMonth && genMonth.value !== month) {
    genMonth.value = month;
  }

  try {
    const filters = getLedgerFilterParams();
    const hasFilter =
      filters.search ||
      filters.floor !== "ALL" ||
      filters.room !== "ALL" ||
      filters.status !== "ALL" ||
      filters.food !== "ALL";

    const promises = [
      fetchMonthlyBills(month, {
        page: state.ledgerPage,
        limit: state.ledgerLimit,
        ...filters,
      }),
      fetchExpenses(month),
    ];
    if (monthChanged || hasFilter || state.ledgerPage > 1 || !state.monthAllBills.length) {
      promises.push(fetchMonthlyBills(month, { page: 1, limit: 100 }));
    }

    const [billsRes, expensesRes, allRes] = await Promise.all(promises);
    state.bills = billsRes.items || billsRes.bills || [];
    state.ledgerTotal = Number(billsRes.total ?? state.bills.length);
    state.ledgerTotalPages = Number(billsRes.total_pages || 1);
    state.monthAllBills = allRes ? allRes.items || allRes.bills || [] : state.bills;
    state.expenses = expensesRes.expenses || [];
    state.summary = billsRes.summary || state.summary;
    renderKpis();
    renderLedgerTable();
    renderExpensesList();
    syncRoomUtilityInputsFromBills();
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function loadRoomsAndBoarders() {
  const [roomsRes, activeRes, allRes] = await Promise.all([
    fetchRooms(),
    fetchBoarders(false),
    fetchBoarders(true),
  ]);
  state.rooms = roomsRes.rooms || [];
  state.boarders = activeRes.boarders || [];
  state.allBoarders = allRes.boarders || [];
  renderRoomFilterOptions();
  renderRoomUtilityInputs();
  renderModalBoardersList();
  populateModalRoomSelect();
}

function populateModalRoomSelect() {
  const select = document.getElementById("boarder-room-select");
  if (!select) {
    return;
  }
  const previous = select.value;
  select.innerHTML = "";
  state.rooms.forEach((room) => {
    const opt = document.createElement("option");
    opt.value = String(room.id);
    opt.dataset.baseRent = String(room.base_rent);
    const occupied = Number(room.active_boarder_count || 0);
    const maxBeds = Number(room.max_beds || 3);
    const floorTag = room.floor === "1st Floor" ? "1F" : "GF";
    opt.textContent = `Room ${room.room_no} (${floorTag} · ${occupied}/${maxBeds} Beds)`;
    select.appendChild(opt);
  });
  if (previous && [...select.options].some((o) => o.value === previous)) {
    select.value = previous;
  }
}

function renderModalBoardersList() {
  const listEl = document.getElementById("modal-boarders-list");
  if (!listEl) {
    return;
  }

  const baseList = state.includeMovedOutInModal ? state.allBoarders : state.boarders;
  const needle = (state.boarderModalSearch || "").trim().toLowerCase();
  const sourceList = needle
    ? baseList.filter(
        (b) =>
          String(b.name || "").toLowerCase().includes(needle) ||
          String(b.phone || "").toLowerCase().includes(needle) ||
          String(b.room_no || "").toLowerCase().includes(needle)
      )
    : baseList;

  if (!sourceList.length) {
    listEl.innerHTML = '<p class="form-hint">No boarders match this search.</p>';
    return;
  }

  listEl.innerHTML = sourceList
    .map((b) => {
      const selectedClass = state.editingBoarderId === b.id ? "is-selected" : "";
      const isMovedOut = String(b.moveout_status || "").toUpperCase() === "MOVED_OUT";
      const statusBadge = isMovedOut
        ? '<span class="status-pill status-neutral">Moved Out</span>'
        : b.food_opt_in
          ? '<span class="status-pill badge-emerald">Food: Yes</span>'
          : '<span class="status-pill status-neutral">Food: No</span>';

      return `
        <div class="boarder-item-card ${selectedClass}">
          <div>
            <div class="boarder-cell-name">${escapeHtml(toTitleCase(b.name))}</div>
            <div class="boarder-cell-sub tabular-nums">Room ${escapeHtml(b.room_no)} • ${escapeHtml(b.phone)}</div>
          </div>
          <div class="row-actions">
            ${statusBadge}
            <button type="button" class="btn-3d btn-secondary-3d btn-sm-3d" data-edit-boarder="${b.id}">
              <i data-lucide="pencil"></i>
              <span>${isMovedOut ? "View / PDF" : "Edit"}</span>
            </button>
          </div>
        </div>
      `;
    })
    .join("");

  initIcons();
}

function renderAuditLogs() {
  const listEl = document.getElementById("audit-logs-list");
  const pageInfo = document.getElementById("audit-page-info");
  const prevBtn = document.getElementById("audit-prev-btn");
  const nextBtn = document.getElementById("audit-next-btn");
  if (!listEl) {
    return;
  }
  if (pageInfo && prevBtn && nextBtn) {
    pageInfo.textContent = `Page ${state.auditPage} of ${state.auditTotalPages} • ${state.auditTotal} event(s)`;
    prevBtn.disabled = state.auditPage <= 1;
    nextBtn.disabled = state.auditPage >= state.auditTotalPages;
  }
  if (!state.auditItems.length) {
    listEl.innerHTML = '<p class="form-hint">No audit log events match this filter.</p>';
    return;
  }
  listEl.innerHTML = state.auditItems
    .map((item) => {
      const oldTxt = item.old_value ? `Old: ${JSON.stringify(item.old_value)}` : "";
      const newTxt = item.new_value ? `New: ${JSON.stringify(item.new_value)}` : "";
      return `
        <div class="ticket-card">
          <div class="ticket-card-head">
            <div>
              <span class="status-pill badge-teal">${escapeHtml(item.action)}</span>
              <span class="boarder-cell-sub"> • ${escapeHtml(item.target_table)} #${escapeHtml(item.target_id)}</span>
            </div>
            <span class="boarder-cell-sub tabular-nums">${escapeHtml(item.actor_role)}: ${escapeHtml(item.actor_id)} • ${escapeHtml(item.created_at || "")}</span>
          </div>
          ${oldTxt || newTxt ? `<div class="audit-diff-line">${escapeHtml(oldTxt)}${oldTxt && newTxt ? "  →  " : ""}${escapeHtml(newTxt)}</div>` : ""}
        </div>
      `;
    })
    .join("");
}

async function loadAuditLogs(page = state.auditPage) {
  state.auditPage = Math.max(1, page);
  const action = document.getElementById("audit-filter-action")?.value || "ALL";
  const month = document.getElementById("audit-filter-month")?.value || "";
  const start_date = document.getElementById("audit-filter-start")?.value || "";
  const end_date = document.getElementById("audit-filter-end")?.value || "";
  const search = (document.getElementById("audit-filter-search")?.value || "").trim();
  try {
    const res = await fetchAuditLogs({
      page: state.auditPage,
      limit: state.auditLimit,
      action,
      month,
      start_date,
      end_date,
      search,
    });
    state.auditItems = res.items || [];
    state.auditTotal = Number(res.total || 0);
    state.auditTotalPages = Number(res.total_pages || 1);
    renderAuditLogs();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderPendingUpiQueue() {
  const cardEl = document.getElementById("pending-upi-card");
  const titleEl = document.getElementById("pending-upi-title");
  const sectionEl = document.getElementById("pending-payments");
  const badgeEl = document.getElementById("pending-upi-badge");
  const listEl = document.getElementById("pending-payments-list");
  const pagBar = document.getElementById("pending-upi-pagination");
  const pageInfo = document.getElementById("pending-upi-page-info");
  const prevBtn = document.getElementById("pending-upi-prev-btn");
  const nextBtn = document.getElementById("pending-upi-next-btn");

  const total = state.pendingUpiTotal;
  const navUpiBtn = document.getElementById("nav-pending-upi-btn");
  const navUpiLabel = document.getElementById("nav-pending-upi-label");
  if (navUpiBtn && navUpiLabel) {
    navUpiBtn.classList.toggle("is-hidden", total === 0);
    navUpiLabel.textContent = `Pending UPI (${total})`;
  }
  if (cardEl && titleEl) {
    cardEl.classList.toggle("is-hidden", total === 0);
    titleEl.textContent = `Pending UPI Approvals (${total})`;
  }
  if (sectionEl) {
    sectionEl.classList.toggle("is-hidden", total === 0);
  }
  if (badgeEl) {
    badgeEl.textContent = `${total} Pending`;
  }
  if (pagBar && pageInfo && prevBtn && nextBtn) {
    pagBar.classList.toggle("is-hidden", total <= state.pendingUpiLimit);
    pageInfo.textContent = `Page ${state.pendingUpiPage} of ${state.pendingUpiTotalPages} • ${total} pending`;
    prevBtn.disabled = state.pendingUpiPage <= 1;
    nextBtn.disabled = state.pendingUpiPage >= state.pendingUpiTotalPages;
  }
  if (!listEl) {
    return;
  }
  if (!state.pendingUpiItems.length) {
    listEl.innerHTML = "";
    return;
  }

  listEl.innerHTML = state.pendingUpiItems
    .map((p) => {
      const submittedTime = p.created_at ? p.created_at.replace("T", " ").slice(0, 16) : "-";
      const upiToHtml = p.paid_to_upi_id ? ` • To: ${escapeHtml(p.paid_to_upi_id)}` : "";
      const noteHtml = p.student_note ? `<div class="boarder-cell-sub">Note: ${escapeHtml(p.student_note)}</div>` : "";
      const proofHint = p.has_proof
        ? "Tap screenshot to zoom &amp; match 12-digit UTR in your UPI app"
        : "No screenshot attached — check WhatsApp proof &amp; match 12-digit UTR in your UPI app";
      const cachedProof = state.proofCache.get(Number(p.id));
      const thumbSrcAttr = cachedProof?.proof_image ? `src="${escapeHtml(cachedProof.proof_image)}"` : "";
      const thumbImgClass = cachedProof?.proof_image
        ? "pending-proof-thumb-img"
        : "pending-proof-thumb-img is-hidden";
      const thumbBtnClass = cachedProof?.proof_image
        ? "pending-proof-thumb-btn"
        : "pending-proof-thumb-btn is-loading";
      const proofThumbHtml = p.has_proof
        ? `<button type="button" class="${thumbBtnClass}" data-view-proof="${p.id}" aria-label="Tap to view payment screenshot full size">
              <img class="${thumbImgClass}" data-inline-proof-id="${p.id}" ${thumbSrcAttr} alt="Payment screenshot proof">
              <span class="pending-proof-fallback is-hidden" data-inline-proof-fallback="${p.id}">Tap to view</span>
              <span class="pending-proof-zoom-tag">Tap to zoom</span>
            </button>`
        : "";
      return `
        <article class="pending-upi-row" data-payment-id="${p.id}">
          <div class="pending-upi-content">
            ${proofThumbHtml}
            <div class="pending-upi-info">
              <div class="row-actions">
                <span class="status-pill badge-teal">Room ${escapeHtml(p.room_no)}</span>
                <div class="boarder-cell-name">${escapeHtml(p.boarder_name)}</div>
                <span class="total-amount-pill tabular-nums">${formatInr(p.amount)}</span>
              </div>
              <div class="boarder-cell-sub tabular-nums">
                ${escapeHtml(p.floor)} • ${escapeHtml(p.billing_month)} • ${escapeHtml(p.payment_app || "UPI")}${upiToHtml} • ${escapeHtml(submittedTime)} IST
              </div>
              <div class="boarder-cell-sub">${proofHint}</div>
              ${noteHtml}
            </div>
          </div>
          <div class="row-actions">
            <button type="button" class="pending-utr-code" data-copy-utr="${escapeHtml(p.utr_number)}" title="Copy 12-digit UTR">
              <span class="tabular-nums">${escapeHtml(p.utr_number)}</span>
              <i data-lucide="copy" class="icon-sm"></i>
            </button>
            <button type="button" class="btn-3d btn-emerald-3d btn-xs-3d" data-approve-payment="${p.id}">
              <i data-lucide="check"></i>
              <span>Approve</span>
            </button>
            <button type="button" class="btn-3d btn-rose-3d btn-xs-3d" data-reject-payment="${p.id}">
              <i data-lucide="x"></i>
              <span>Reject</span>
            </button>
          </div>
        </article>
      `;
    })
    .join("");
  initIcons();
  hydrateInlinePaymentProofs();
}

function hydrateInlinePaymentProofs() {
  state.pendingUpiItems.forEach((p) => {
    const paymentId = Number(p.id);
    if (!p.has_proof || state.proofCache.has(paymentId)) {
      return;
    }
    fetchPaymentProof(paymentId)
      .then((res) => {
        if (!res?.proof_image) {
          return;
        }
        state.proofCache.set(paymentId, res);
        const imgEl = document.querySelector(`[data-inline-proof-id="${paymentId}"]`);
        const btnEl = imgEl?.closest("[data-view-proof]");
        const fallbackEl = document.querySelector(`[data-inline-proof-fallback="${paymentId}"]`);
        if (imgEl) {
          imgEl.src = res.proof_image;
          imgEl.classList.remove("is-hidden");
        }
        btnEl?.classList.remove("is-loading");
        fallbackEl?.classList.add("is-hidden");
      })
      .catch(() => {
        const imgEl = document.querySelector(`[data-inline-proof-id="${paymentId}"]`);
        const btnEl = imgEl?.closest("[data-view-proof]");
        const fallbackEl = document.querySelector(`[data-inline-proof-fallback="${paymentId}"]`);
        btnEl?.classList.remove("is-loading");
        fallbackEl?.classList.remove("is-hidden");
      });
  });
}

async function loadPendingUpiPayments(page = state.pendingUpiPage) {
  state.pendingUpiPage = Math.max(1, page);
  try {
    const res = await fetchPendingUpiPayments({
      page: state.pendingUpiPage,
      limit: state.pendingUpiLimit,
    });
    state.pendingUpiItems = res.items || [];
    state.pendingUpiTotal = Number(res.pending_count ?? res.total ?? 0);
    state.pendingUpiTotalPages = Number(res.total_pages || 1);
    renderPendingUpiQueue();
  } catch {
    // Keep polling silent on transient background refresh error
  }
}

function renderAdminTickets() {
  const listEl = document.getElementById("admin-tickets-list");
  const pageInfo = document.getElementById("tickets-page-info");
  const prevBtn = document.getElementById("tickets-prev-btn");
  const nextBtn = document.getElementById("tickets-next-btn");
  if (!listEl) {
    return;
  }
  if (pageInfo && prevBtn && nextBtn) {
    pageInfo.textContent = `Page ${state.ticketPage} of ${state.ticketTotalPages} • ${state.ticketTotal} ticket(s)`;
    prevBtn.disabled = state.ticketPage <= 1;
    nextBtn.disabled = state.ticketPage >= state.ticketTotalPages;
  }
  if (!state.tickets.length) {
    listEl.innerHTML = '<p class="form-hint">No maintenance tickets match this filter.</p>';
    return;
  }
  listEl.innerHTML = state.tickets
    .map((t) => {
      const st = String(t.status || "OPEN").toUpperCase();
      const isResolved = st === "RESOLVED";
      const pillClass =
        isResolved ? "status-paid" : st === "IN_PROGRESS" ? "badge-teal" : "status-pending";
      const noteText = String(t.admin_note || "").trim();
      const controlsHtml = isResolved
        ? `
          <div class="ticket-resolved-bar">
            <i data-lucide="check-circle-2"></i>
            <span>Issue Solved &amp; Locked${noteText ? ` • Note: ${escapeHtml(noteText)}` : ""}</span>
          </div>
        `
        : `
          <div class="ticket-controls-row">
            <select class="form-select form-input-sm" data-ticket-status>
              <option value="OPEN" ${st === "OPEN" ? "selected" : ""}>OPEN</option>
              <option value="IN_PROGRESS" ${st === "IN_PROGRESS" ? "selected" : ""}>IN_PROGRESS</option>
              <option value="RESOLVED">RESOLVED</option>
            </select>
            <input type="text" maxlength="300" class="form-input form-input-sm" data-ticket-note placeholder="Admin update note..." value="${escapeHtml(noteText)}">
            <button type="button" class="btn-3d btn-primary-3d btn-xs-3d" data-save-ticket="${t.id}">
              <span>Update</span>
            </button>
          </div>
        `;
      return `
        <div class="ticket-card" data-ticket-id="${t.id}">
          <div class="ticket-card-head">
            <div>
              <div class="boarder-cell-name">Room ${escapeHtml(t.room_no)} • ${escapeHtml(t.boarder_name)}</div>
              <div class="boarder-cell-sub">${escapeHtml(t.category)} — <strong>${escapeHtml(t.title)}</strong> (${escapeHtml(t.floor)})</div>
            </div>
            <span class="status-pill ${pillClass}">${escapeHtml(st)}</span>
          </div>
          <p class="boarder-cell-sub">${escapeHtml(t.description)}</p>
          ${controlsHtml}
        </div>
      `;
    })
    .join("");
  initIcons();
}

async function loadAdminTickets(page = state.ticketPage) {
  state.ticketPage = Math.max(1, page);
  const floor = document.getElementById("ticket-filter-floor")?.value || "ALL";
  const status = document.getElementById("ticket-filter-status")?.value || "ALL";
  const search = (document.getElementById("ticket-filter-search")?.value || "").trim();
  try {
    const res = await fetchAdminTickets({
      page: state.ticketPage,
      limit: state.ticketLimit,
      floor,
      status,
      search,
    });
    state.tickets = res.items || [];
    state.ticketTotal = Number(res.total || 0);
    state.ticketTotalPages = Number(res.total_pages || 1);
    renderAdminTickets();
  } catch (error) {
    showToast(error.message, "error");
  }
}

function renderExpensesList() {
  const listEl = document.getElementById("expenses-list");
  if (!listEl) {
    return;
  }

  if (!state.expenses.length) {
    listEl.innerHTML = '<p class="form-hint">No expenses recorded for this month yet.</p>';
    return;
  }

  listEl.innerHTML = state.expenses
    .map(
      (exp) => `
      <div class="boarder-item-card">
        <div>
          <div class="boarder-cell-name">${escapeHtml(exp.description)}</div>
          <div class="boarder-cell-sub">${escapeHtml(exp.category)} • <span class="tabular-nums">${formatInr(exp.amount)}</span></div>
        </div>
        <button type="button" class="btn-3d btn-secondary-3d btn-xs-3d" data-delete-expense="${exp.id}">
          <i data-lucide="trash-2"></i>
          <span>Remove</span>
        </button>
      </div>
    `
    )
    .join("");

  initIcons();
}

function resetBoarderForm() {
  state.editingBoarderId = null;
  document.getElementById("boarder-form-title").textContent = "Add New Student";
  document.getElementById("boarder-name-input").value = "";
  document.getElementById("boarder-phone-input").value = "";
  document.getElementById("boarder-guardian-input").value = "";
  const pinInput = document.getElementById("boarder-pin-input");
  pinInput.value = "";
  pinInput.required = true;
  pinInput.placeholder = "e.g. 1234";
  document.getElementById("boarder-food-checkbox").checked = true;

  const roomSelect = document.getElementById("boarder-room-select");
  if (roomSelect && roomSelect.options.length > 0) {
    roomSelect.selectedIndex = 0;
    const selectedOpt = roomSelect.options[0];
    document.getElementById("boarder-rent-input").value = selectedOpt.dataset.baseRent || "";
  }

  document.getElementById("boarder-deactivate-btn").classList.add("is-hidden");
  document.getElementById("boarder-moveout-btn").classList.add("is-hidden");
  document.getElementById("boarder-settlement-pdf-btn").classList.add("is-hidden");
  document.getElementById("boarder-save-label").textContent = "Add Student";
  renderModalBoardersList();
}

function loadBoarderIntoForm(boarderId) {
  const boarder =
    state.allBoarders.find((b) => Number(b.id) === Number(boarderId)) ||
    state.boarders.find((b) => Number(b.id) === Number(boarderId));
  if (!boarder) {
    return;
  }

  const isMovedOut = String(boarder.moveout_status || "").toUpperCase() === "MOVED_OUT";
  state.editingBoarderId = Number(boarder.id);
  document.getElementById("boarder-form-title").textContent = isMovedOut
    ? `${boarder.name} (Moved Out)`
    : `Edit ${boarder.name}`;
  document.getElementById("boarder-name-input").value = boarder.name || "";
  document.getElementById("boarder-phone-input").value = boarder.phone || "";
  document.getElementById("boarder-guardian-input").value = boarder.guardian_phone || "";
  const pinInput = document.getElementById("boarder-pin-input");
  pinInput.value = "";
  pinInput.required = false;
  pinInput.placeholder = "Leave blank to keep PIN";
  document.getElementById("boarder-food-checkbox").checked = Boolean(boarder.food_opt_in);

  const roomSelect = document.getElementById("boarder-room-select");
  roomSelect.value = String(boarder.room_id);
  const matchingRoom = state.rooms.find((r) => Number(r.id) === Number(boarder.room_id));
  document.getElementById("boarder-rent-input").value = matchingRoom ? matchingRoom.base_rent : "";

  document.getElementById("boarder-deactivate-btn").classList.toggle("is-hidden", isMovedOut);
  document.getElementById("boarder-moveout-btn").classList.toggle("is-hidden", isMovedOut);
  document.getElementById("boarder-settlement-pdf-btn").classList.remove("is-hidden");
  document.getElementById("boarder-save-label").textContent = "Save Changes";
  renderModalBoardersList();
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.className = "sr-only";
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand("copy");
  textarea.remove();
}

function bindEvents() {
  document.getElementById("logout-btn")?.addEventListener("click", () => {
    clearAllDisplayCaches();
    window.sessionStorage.clear();
    window.location.href = "index.html";
  });

  document.getElementById("nav-billing-btn")?.addEventListener("click", () => {
    document.getElementById("workspace-grid")?.scrollIntoView({ behavior: "smooth", block: "start" });
  });

  document.getElementById("only-occupied-toggle")?.addEventListener("change", (event) => {
    state.onlyOccupiedRooms = Boolean(event.target.checked);
    applyUtilityFloorVisibility();
  });

  document.getElementById("boarder-modal-search")?.addEventListener(
    "input",
    debounce((event) => {
      state.boarderModalSearch = event.target.value || "";
      renderModalBoardersList();
    }, 250)
  );

  document.getElementById("top-month-input")?.addEventListener("change", (event) => {
    if (event.target.value) {
      loadMonthlyLedger(event.target.value);
    }
  });

  document.getElementById("gen-month-input")?.addEventListener("change", (event) => {
    if (event.target.value) {
      loadMonthlyLedger(event.target.value);
    }
  });

  document.getElementById("toggle-billing-panel-btn")?.addEventListener("click", () => {
    const body = document.getElementById("billing-form-body");
    const grid = document.getElementById("workspace-grid");
    const btn = document.getElementById("toggle-billing-panel-btn");
    const isHidden = body.classList.toggle("is-hidden");
    grid?.classList.toggle("is-panel-collapsed", isHidden);
    btn.setAttribute("aria-expanded", String(!isHidden));
    btn.innerHTML = isHidden
      ? '<i data-lucide="chevron-down"></i><span>Expand</span>'
      : '<i data-lucide="chevron-up"></i><span>Collapse</span>';
    initIcons();
  });

  document.getElementById("filter-floor")?.addEventListener("change", () => {
    renderRoomFilterOptions();
    loadMonthlyLedger(state.selectedMonth, 1);
  });

  const debouncedLedgerSearch = debounce(() => {
    loadMonthlyLedger(state.selectedMonth, 1);
  }, 300);
  document.getElementById("filter-search")?.addEventListener("input", debouncedLedgerSearch);

  ["filter-room", "filter-status", "filter-food"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => {
      loadMonthlyLedger(state.selectedMonth, 1);
    });
  });

  document.getElementById("ledger-prev-btn")?.addEventListener("click", () => {
    if (state.ledgerPage > 1) {
      loadMonthlyLedger(state.selectedMonth, state.ledgerPage - 1);
    }
  });
  document.getElementById("ledger-next-btn")?.addEventListener("click", () => {
    if (state.ledgerPage < state.ledgerTotalPages) {
      loadMonthlyLedger(state.selectedMonth, state.ledgerPage + 1);
    }
  });

  document.getElementById("utility-floor-tabs")?.addEventListener("click", (event) => {
    const tabBtn = event.target.closest("[data-floor-tab]");
    if (!tabBtn) {
      return;
    }
    state.activeUtilityFloor = tabBtn.dataset.floorTab;
    document.querySelectorAll("#utility-floor-tabs .floor-tab-btn").forEach((btn) => {
      btn.classList.toggle("is-active", btn === tabBtn);
    });
    applyUtilityFloorVisibility();
  });

  document.getElementById("utility-rooms-list")?.addEventListener("click", async (event) => {
    const toggleBtn = event.target.closest("[data-toggle-split]");
    if (toggleBtn) {
      const splitBox = document.getElementById(`custom-split-${toggleBtn.dataset.toggleSplit}`);
      splitBox?.classList.toggle("is-hidden");
      return;
    }

    const saveRoomBtn = event.target.closest("[data-save-room]");
    if (!saveRoomBtn) {
      return;
    }
    const row = saveRoomBtn.closest(".utility-room-row");
    if (!row || row.classList.contains("is-vacant") || row.dataset.allPaid === "true") {
      return;
    }

    const billingMonth = document.getElementById("gen-month-input")?.value || state.selectedMonth;
    const foodRate = Number(document.getElementById("food-rate-input")?.value || 0);
    const { roomEntry } = extractRoomUtilityPayload(row);

    saveRoomBtn.disabled = true;
    try {
      const res = await generateMonthlyBills({
        billing_month: billingMonth,
        monthly_food_rate: foodRate,
        rooms: [roomEntry],
      });
      clearAllDisplayCaches();
      showToast(res.message || `Saved Room ${row.dataset.roomNo}.`, "success");
      await loadMonthlyLedger(billingMonth);
    } catch (error) {
      showToast(error.message, "error");
      saveRoomBtn.disabled = false;
    }
  });

  document.getElementById("generate-bills-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const billingMonth = document.getElementById("gen-month-input")?.value || state.selectedMonth;
    const foodRateInput = document.getElementById("food-rate-input");
    const foodRate = Number(foodRateInput?.value || 0);
    const foodRateChanged = String(foodRateInput?.value ?? "") !== String(state.savedFoodRate ?? "");
    const submitBtn = document.getElementById("generate-bills-btn");

    const monthAlreadyHasBills = state.bills.length > 0;
    const roomRows = document.querySelectorAll("#utility-rooms-list .utility-room-row");
    const roomsPayload = [];
    roomRows.forEach((row) => {
      if (row.classList.contains("is-vacant") || row.dataset.allPaid === "true") {
        return;
      }

      const { roomEntry, rawElec, rawWater, hasAnyOverride, hasOverrideChange } =
        extractRoomUtilityPayload(row);

      if (monthAlreadyHasBills) {
        if (row.dataset.hasSavedBills === "true") {
          const elecChanged = rawElec !== (row.dataset.initialElec ?? "");
          const waterChanged = rawWater !== (row.dataset.initialWater ?? "");
          if (!elecChanged && !waterChanged && !hasOverrideChange && !foodRateChanged) {
            return;
          }
        } else if (rawElec === "" && rawWater === "" && !hasAnyOverride) {
          // Leave untouched unbilled rooms out so saving 1 remaining room never fills others with 0.
          return;
        }
      }

      roomsPayload.push(roomEntry);
    });

    if (!roomsPayload.length) {
      showToast(
        monthAlreadyHasBills
          ? "No new or modified unpaid rooms to update (saved & paid bills preserved)."
          : "No occupied rooms available to bill.",
        "info"
      );
      return;
    }

    submitBtn.disabled = true;
    try {
      const res = await generateMonthlyBills({
        billing_month: billingMonth,
        monthly_food_rate: foodRate,
        rooms: roomsPayload,
      });
      clearAllDisplayCaches();
      showToast(res.message || "Monthly bills calculated & saved.", "success");
      await loadMonthlyLedger(billingMonth);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      submitBtn.disabled = false;
    }
  });

  document.getElementById("ledger-tbody")?.addEventListener("click", async (event) => {
    const undoBtn = event.target.closest('[data-action="mark-pending"]');
    if (undoBtn) {
      const billId = Number(undoBtn.dataset.billId);
      if (!window.confirm("Undo PAID status and mark this bill back to PENDING?")) {
        return;
      }
      undoBtn.disabled = true;
      try {
        await markBillPending(billId);
        clearAllDisplayCaches();
        showToast("Bill reverted to PENDING.", "info");
        await loadMonthlyLedger(state.selectedMonth);
      } catch (error) {
        showToast(error.message, "error");
        await loadMonthlyLedger(state.selectedMonth);
      }
      return;
    }

    const btn = event.target.closest('[data-action="mark-paid"]');
    if (!btn) {
      return;
    }
    const billId = Number(btn.dataset.billId);
    const targetBill = state.bills.find((b) => Number(b.id) === billId);
    state.activeMarkPaidBillId = billId;
    state.activeMarkPaidMode = "CASH";

    const metaEl = document.getElementById("mark-paid-meta");
    if (metaEl && targetBill) {
      metaEl.textContent = `${targetBill.boarder_name} • Room ${targetBill.room_no} • ${formatInr(targetBill.total_amount)}`;
    }
    const utrInp = document.getElementById("mark-paid-utr-input");
    if (utrInp) {
      utrInp.value = "";
    }
    document.querySelectorAll("#mark-paid-tabs [data-pay-tab]").forEach((t) => {
      t.classList.toggle("is-active", t.dataset.payTab === "CASH");
    });
    document.getElementById("mark-paid-upi-fields")?.classList.add("is-hidden");
    const confirmLbl = document.getElementById("confirm-mark-paid-label");
    if (confirmLbl) {
      confirmLbl.textContent = "Confirm Cash Paid";
    }
    const upiTabBtn = document.querySelector('#mark-paid-tabs [data-pay-tab="UPI_UTR"]');
    if (upiTabBtn) {
      upiTabBtn.classList.toggle("is-hidden", !state.enableUpiUtr);
    }

    const markModal = document.getElementById("mark-paid-modal");
    markModal?.classList.add("is-open");
    markModal?.setAttribute("aria-hidden", "false");
  });

  // Mark Paid Modal (Cash Default + Optional UPI 12-Digit UTR)
  const markPaidModal = document.getElementById("mark-paid-modal");
  const closeMarkPaidModal = () => {
    markPaidModal?.classList.remove("is-open");
    markPaidModal?.setAttribute("aria-hidden", "true");
    state.activeMarkPaidBillId = null;
  };
  document.getElementById("close-mark-paid-btn")?.addEventListener("click", closeMarkPaidModal);
  markPaidModal?.addEventListener("click", (event) => {
    if (event.target === markPaidModal) {
      closeMarkPaidModal();
    }
  });
  document.getElementById("mark-paid-tabs")?.addEventListener("click", (event) => {
    const tabBtn = event.target.closest("[data-pay-tab]");
    if (!tabBtn) {
      return;
    }
    state.activeMarkPaidMode = tabBtn.dataset.payTab;
    document.querySelectorAll("#mark-paid-tabs [data-pay-tab]").forEach((b) => {
      b.classList.toggle("is-active", b === tabBtn);
    });
    const isUpi = state.activeMarkPaidMode === "UPI_UTR";
    document.getElementById("mark-paid-upi-fields")?.classList.toggle("is-hidden", !isUpi);
    const confirmLbl = document.getElementById("confirm-mark-paid-label");
    if (confirmLbl) {
      confirmLbl.textContent = isUpi ? "Confirm UPI Paid" : "Confirm Cash Paid";
    }
  });
  const markUtrInput = document.getElementById("mark-paid-utr-input");
  markUtrInput?.addEventListener("input", () => {
    markUtrInput.value = markUtrInput.value.replace(/\D/g, "").slice(0, 12);
  });
  document.getElementById("mark-paid-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.activeMarkPaidBillId) {
      return;
    }
    const confirmBtn = document.getElementById("confirm-mark-paid-btn");
    const payload =
      state.activeMarkPaidMode === "UPI_UTR"
        ? {
            payment_mode: "UPI_UTR",
            utr_number: markUtrInput?.value.trim() || "",
            payment_app: document.getElementById("mark-paid-app-select")?.value || "PhonePe",
            paid_to_upi_id: document.getElementById("mark-paid-upi-select")?.value || "",
          }
        : { payment_mode: "CASH" };

    if (payload.payment_mode === "UPI_UTR" && !/^\d{12}$/.test(payload.utr_number)) {
      showToast("Enter an exact 12-digit numeric UTR.", "error");
      return;
    }

    confirmBtn.disabled = true;
    try {
      await markBillPaid(state.activeMarkPaidBillId, payload);
      clearAllDisplayCaches();
      showToast(`Bill marked PAID via ${payload.payment_mode === "UPI_UTR" ? "UPI" : "Cash"}.`, "success");
      closeMarkPaidModal();
      await Promise.all([
        loadMonthlyLedger(state.selectedMonth, state.ledgerPage),
        loadPendingUpiPayments(state.pendingUpiPage),
      ]);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      confirmBtn.disabled = false;
    }
  });

  // Pending UPI Queue Approve / Reject / Copy UTR
  const rejectModal = document.getElementById("reject-utr-modal");
  const closeRejectModal = () => {
    rejectModal?.classList.remove("is-open");
    rejectModal?.setAttribute("aria-hidden", "true");
    state.activeRejectPaymentId = null;
  };
  document.getElementById("close-reject-utr-btn")?.addEventListener("click", closeRejectModal);
  rejectModal?.addEventListener("click", (event) => {
    if (event.target === rejectModal) {
      closeRejectModal();
    }
  });
  rejectModal?.querySelectorAll("[data-reject-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inp = document.getElementById("reject-reason-input");
      if (inp) {
        inp.value = btn.dataset.rejectPreset || "";
      }
    });
  });

  // Payment Screenshot Proof Lightbox Viewer
  const proofModal = document.getElementById("proof-viewer-modal");
  const proofImg = document.getElementById("proof-viewer-img");
  const proofMeta = document.getElementById("proof-viewer-meta");
  const closeProofModal = () => {
    proofModal?.classList.remove("is-open");
    proofModal?.setAttribute("aria-hidden", "true");
    if (proofImg) {
      proofImg.removeAttribute("src");
    }
  };
  document.getElementById("close-proof-viewer-btn")?.addEventListener("click", closeProofModal);
  proofModal?.addEventListener("click", (event) => {
    if (event.target === proofModal) {
      closeProofModal();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && proofModal?.classList.contains("is-open")) {
      closeProofModal();
    }
  });

  document.getElementById("pending-payments-list")?.addEventListener("click", async (event) => {
    const viewProofBtn = event.target.closest("[data-view-proof]");
    if (viewProofBtn) {
      const paymentId = Number(viewProofBtn.dataset.viewProof);
      viewProofBtn.disabled = true;
      try {
        const res = state.proofCache.get(paymentId) || (await fetchPaymentProof(paymentId));
        if (res?.proof_image) {
          state.proofCache.set(paymentId, res);
        }
        if (proofMeta) {
          proofMeta.innerHTML = `
            <div><strong>${escapeHtml(toTitleCase(res.boarder_name))}</strong> • Room ${escapeHtml(res.room_no)} • ${escapeHtml(res.billing_month)}</div>
            <div><strong class="currency">${formatInr(res.amount)}</strong> • ${escapeHtml(res.payment_app || "UPI")} • UTR: <strong>${escapeHtml(res.utr_number)}</strong></div>
          `;
        }
        if (proofImg) {
          proofImg.src = res.proof_image;
        }
        proofModal?.classList.add("is-open");
        proofModal?.setAttribute("aria-hidden", "false");
      } catch (error) {
        showToast(error.message, "error");
      } finally {
        viewProofBtn.disabled = false;
      }
      return;
    }

    const copyBtn = event.target.closest("[data-copy-utr]");
    if (copyBtn) {
      const utr = copyBtn.dataset.copyUtr || "";
      try {
        await copyTextToClipboard(utr);
        showToast(`Copied UTR: ${utr}`, "success");
      } catch {
        showToast("Could not copy UTR.", "error");
      }
      return;
    }

    const approveBtn = event.target.closest("[data-approve-payment]");
    if (approveBtn) {
      const paymentId = Number(approveBtn.dataset.approvePayment);
      approveBtn.disabled = true;
      try {
        await approveUpiPayment(paymentId);
        state.proofCache.delete(paymentId);
        clearAllDisplayCaches();
        showToast("UPI payment approved & bill marked PAID.", "success");
        await Promise.all([
          loadPendingUpiPayments(state.pendingUpiPage),
          loadMonthlyLedger(state.selectedMonth, state.ledgerPage),
        ]);
      } catch (error) {
        showToast(error.message, "error");
        approveBtn.disabled = false;
      }
      return;
    }

    const rejectBtn = event.target.closest("[data-reject-payment]");
    if (rejectBtn) {
      const paymentId = Number(rejectBtn.dataset.rejectPayment);
      const item = state.pendingUpiItems.find((p) => Number(p.id) === paymentId);
      state.activeRejectPaymentId = paymentId;
      const metaEl = document.getElementById("reject-utr-meta");
      if (metaEl && item) {
        metaEl.textContent = `${item.boarder_name} • Room ${item.room_no} • UTR ${item.utr_number}`;
      }
      const inp = document.getElementById("reject-reason-input");
      if (inp) {
        inp.value = "";
      }
      rejectModal?.classList.add("is-open");
      rejectModal?.setAttribute("aria-hidden", "false");
    }
  });

  document.getElementById("reject-utr-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.activeRejectPaymentId) {
      return;
    }
    const reason = document.getElementById("reject-reason-input")?.value.trim() || "";
    if (!reason) {
      showToast("Please provide a short rejection reason.", "warning");
      return;
    }
    const confirmBtn = document.getElementById("confirm-reject-utr-btn");
    confirmBtn.disabled = true;
    try {
      await rejectUpiPayment(state.activeRejectPaymentId, reason);
      clearAllDisplayCaches();
      showToast("UPI UTR rejected; student can resubmit.", "info");
      closeRejectModal();
      await Promise.all([
        loadPendingUpiPayments(state.pendingUpiPage),
        loadMonthlyLedger(state.selectedMonth, state.ledgerPage),
      ]);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      confirmBtn.disabled = false;
    }
  });

  document.getElementById("pending-upi-prev-btn")?.addEventListener("click", () => {
    if (state.pendingUpiPage > 1) {
      loadPendingUpiPayments(state.pendingUpiPage - 1);
    }
  });
  document.getElementById("pending-upi-next-btn")?.addEventListener("click", () => {
    if (state.pendingUpiPage < state.pendingUpiTotalPages) {
      loadPendingUpiPayments(state.pendingUpiPage + 1);
    }
  });

  document.getElementById("copy-summary-btn")?.addEventListener("click", async () => {
    try {
      const floor = document.getElementById("copy-floor-select")?.value || "ALL";
      const data = await fetchGroupSummary(state.selectedMonth, floor, false);
      await copyTextToClipboard(data.summary_text || "");
      const label = floor === "ALL" ? "Full SANTI VILLA" : floor;
      showToast(`${label} group summary copied to clipboard!`, "success");
    } catch (error) {
      showToast(error.message || "Could not copy group summary.", "error");
    }
  });

  // WhatsApp Group & Bulk Sender Hub Modal
  const waHubModal = document.getElementById("wa-hub-modal");
  const closeWaHub = () => {
    waHubModal?.classList.remove("is-open");
    waHubModal?.setAttribute("aria-hidden", "true");
  };

  async function refreshWaGroupPreview() {
    const floor = document.getElementById("wa-hub-floor")?.value || "ALL";
    const compact = (document.getElementById("wa-hub-format")?.value || "detailed") === "compact";
    const previewEl = document.getElementById("wa-group-preview");
    const shareLink = document.getElementById("wa-group-share-link");
    if (previewEl) {
      previewEl.textContent = "Generating formatted WhatsApp summary...";
    }
    try {
      const data = await fetchGroupSummary(state.selectedMonth, floor, compact);
      state.lastGroupSummaryText = data.summary_text || "";
      if (previewEl) {
        previewEl.textContent = state.lastGroupSummaryText;
      }
      if (shareLink) {
        shareLink.href = data.whatsapp_share_url || "#";
      }
    } catch (error) {
      if (previewEl) {
        previewEl.textContent = error.message;
      }
    }
  }

  function getBulkQueueBills() {
    const filter = document.getElementById("wa-bulk-filter")?.value || "PENDING";
    const sourceBills = state.monthAllBills.length ? state.monthAllBills : state.bills;
    return sourceBills.filter((b) => {
      if (!b.whatsapp_link) {
        return false;
      }
      if (filter === "PENDING") {
        return String(b.status).toUpperCase() !== "PAID";
      }
      return true;
    });
  }

  function renderBulkQueue() {
    const listEl = document.getElementById("wa-queue-list");
    const progEl = document.getElementById("wa-bulk-progress");
    const nextBtn = document.getElementById("wa-send-next-btn");
    const nextLbl = document.getElementById("wa-send-next-label");
    if (!listEl || !progEl) {
      return;
    }

    const queue = getBulkQueueBills();
    const sentCount = queue.filter((b) => state.sentBillIds.has(Number(b.id))).length;
    progEl.textContent = `${sentCount} / ${queue.length} Sent`;

    const nextPending = queue.find((b) => !state.sentBillIds.has(Number(b.id)));
    if (nextBtn && nextLbl) {
      nextBtn.disabled = !nextPending;
      nextLbl.textContent = nextPending
        ? `Send Next: Room ${nextPending.room_no} — ${nextPending.boarder_name} (${formatInr(nextPending.total_amount)})`
        : queue.length > 0
          ? "All Students Sent!"
          : "No Students in Queue";
    }

    if (!queue.length) {
      listEl.innerHTML = '<p class="form-hint">No bills match this recipient filter for the selected month.</p>';
      return;
    }

    listEl.innerHTML = queue
      .map((b) => {
        const isSent = state.sentBillIds.has(Number(b.id));
        return `
          <div class="wa-queue-item ${isSent ? "is-sent" : ""}">
            <div>
              <div class="boarder-cell-name">Room ${escapeHtml(b.room_no)} • ${escapeHtml(b.boarder_name)}</div>
              <div class="boarder-cell-sub tabular-nums">${formatInr(b.total_amount)} • ${escapeHtml(b.status)}</div>
            </div>
            <button type="button" class="btn-3d ${isSent ? "btn-secondary-3d" : "btn-emerald-3d"} btn-xs-3d" data-send-queue-id="${b.id}">
              <i data-lucide="${isSent ? "check" : "message-circle"}"></i>
              <span>${isSent ? "Sent Again" : "Send"}</span>
            </button>
          </div>
        `;
      })
      .join("");
    initIcons();
  }

  document.getElementById("open-wa-hub-btn")?.addEventListener("click", () => {
    const topFloor = document.getElementById("copy-floor-select")?.value || "ALL";
    const hubFloor = document.getElementById("wa-hub-floor");
    if (hubFloor) {
      hubFloor.value = topFloor;
    }
    waHubModal?.classList.add("is-open");
    waHubModal?.setAttribute("aria-hidden", "false");
    refreshWaGroupPreview();
    renderBulkQueue();
  });
  document.getElementById("close-wa-hub-btn")?.addEventListener("click", closeWaHub);
  waHubModal?.addEventListener("click", (event) => {
    if (event.target === waHubModal) {
      closeWaHub();
    }
  });

  document.querySelectorAll("#wa-hub-tabs [data-wa-tab]").forEach((btn, idx) => {
    btn.addEventListener("click", () => {
      document.getElementById("wa-hub-tabs")?.setAttribute("data-active-index", String(idx));
      document.querySelectorAll("#wa-hub-tabs [data-wa-tab]").forEach((b) => {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-selected", String(active));
      });
      const isGroup = btn.dataset.waTab === "group";
      document.getElementById("wa-panel-group")?.classList.toggle("is-hidden", !isGroup);
      document.getElementById("wa-panel-bulk")?.classList.toggle("is-hidden", isGroup);
    });
  });

  ["wa-hub-floor", "wa-hub-format"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", refreshWaGroupPreview);
  });

  document.getElementById("wa-hub-copy-btn")?.addEventListener("click", async () => {
    try {
      await copyTextToClipboard(state.lastGroupSummaryText);
      showToast("Formatted group message copied!", "success");
    } catch {
      showToast("Could not copy message.", "error");
    }
  });

  document.getElementById("wa-bulk-filter")?.addEventListener("change", renderBulkQueue);

  function triggerSingleBillWhatsapp(billId) {
    const sourceBills = state.monthAllBills.length ? state.monthAllBills : state.bills;
    const bill = sourceBills.find((b) => Number(b.id) === Number(billId));
    if (!bill || !bill.whatsapp_link) {
      return;
    }
    window.open(bill.whatsapp_link, "_blank", "noopener,noreferrer");
    state.sentBillIds.add(Number(bill.id));
    renderBulkQueue();
  }

  document.getElementById("wa-queue-list")?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-send-queue-id]");
    if (btn) {
      triggerSingleBillWhatsapp(Number(btn.dataset.sendQueueId));
    }
  });

  document.getElementById("wa-send-next-btn")?.addEventListener("click", () => {
    const queue = getBulkQueueBills();
    const nextBill = queue.find((b) => !state.sentBillIds.has(Number(b.id)));
    if (nextBill) {
      triggerSingleBillWhatsapp(nextBill.id);
    }
  });

  document.getElementById("export-csv-btn")?.addEventListener("click", async () => {
    try {
      await exportMonthlyCsv(state.selectedMonth, getLedgerFilterParams());
      showToast(`Exported full filtered CSV for ${state.selectedMonth}.`, "success");
    } catch (error) {
      showToast(error.message || "Could not export CSV.", "error");
    }
  });

  // Boarder Management Modal
  const boardersModal = document.getElementById("boarders-modal");
  const closeBoardersModal = () => {
    boardersModal?.classList.remove("is-open");
    boardersModal?.setAttribute("aria-hidden", "true");
  };
  document.getElementById("open-boarders-modal-btn")?.addEventListener("click", () => {
    resetBoarderForm();
    boardersModal?.classList.add("is-open");
    boardersModal?.setAttribute("aria-hidden", "false");
  });
  document.getElementById("close-boarders-modal-btn")?.addEventListener("click", closeBoardersModal);
  boardersModal?.addEventListener("click", (event) => {
    if (event.target === boardersModal) {
      closeBoardersModal();
    }
  });

  document.getElementById("show-movedout-checkbox")?.addEventListener("change", (event) => {
    state.includeMovedOutInModal = Boolean(event.target.checked);
    renderModalBoardersList();
  });

  document.getElementById("new-boarder-reset-btn")?.addEventListener("click", resetBoarderForm);
  document.getElementById("modal-boarders-list")?.addEventListener("click", (event) => {
    const editBtn = event.target.closest("[data-edit-boarder]");
    if (editBtn) {
      loadBoarderIntoForm(Number(editBtn.dataset.editBoarder));
    }
  });

  document.getElementById("boarder-room-select")?.addEventListener("change", (event) => {
    const opt = event.target.selectedOptions[0];
    if (opt && opt.dataset.baseRent) {
      document.getElementById("boarder-rent-input").value = opt.dataset.baseRent;
    }
  });

  [
    document.getElementById("boarder-phone-input"),
    document.getElementById("boarder-guardian-input"),
    document.getElementById("boarder-pin-input"),
  ].forEach((input) => {
    input?.addEventListener("input", () => {
      input.value = input.value.replace(/\D/g, "");
    });
  });

  document.getElementById("boarder-crud-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const pinVal = document.getElementById("boarder-pin-input").value.trim();
    const payload = {
      name: toTitleCase(document.getElementById("boarder-name-input").value),
      phone: document.getElementById("boarder-phone-input").value.trim(),
      guardian_phone: document.getElementById("boarder-guardian-input").value.trim(),
      room_id: Number(document.getElementById("boarder-room-select").value),
      food_opt_in: document.getElementById("boarder-food-checkbox").checked,
    };

    if (!state.editingBoarderId || pinVal !== "") {
      payload.pin_code = pinVal;
    }

    const rentVal = document.getElementById("boarder-rent-input").value;
    if (state.editingBoarderId && rentVal !== "") {
      payload.rent = Number(rentVal);
    }

    try {
      if (state.editingBoarderId) {
        await updateBoarder(state.editingBoarderId, payload);
        showToast("Student updated successfully.", "success");
      } else {
        await createBoarder(payload);
        showToast("New student added successfully.", "success");
      }
      clearAllDisplayCaches();
      await loadRoomsAndBoarders();
      await loadMonthlyLedger(state.selectedMonth, state.ledgerPage);
      resetBoarderForm();
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  document.getElementById("boarder-deactivate-btn")?.addEventListener("click", async () => {
    if (!state.editingBoarderId) {
      return;
    }
    try {
      await deactivateBoarder(state.editingBoarderId);
      clearAllDisplayCaches();
      showToast("Student deactivated.", "info");
      await loadRoomsAndBoarders();
      await loadMonthlyLedger(state.selectedMonth, state.ledgerPage);
      resetBoarderForm();
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  // Move-out Final Settlement Modal
  const moveoutModal = document.getElementById("moveout-modal");
  const closeMoveoutModal = () => {
    moveoutModal?.classList.remove("is-open");
    moveoutModal?.setAttribute("aria-hidden", "true");
  };
  document.getElementById("close-moveout-modal-btn")?.addEventListener("click", closeMoveoutModal);
  moveoutModal?.addEventListener("click", (event) => {
    if (event.target === moveoutModal) {
      closeMoveoutModal();
    }
  });

  function renderMoveoutPreview(settlement) {
    state.moveoutSettlement = settlement;
    document.getElementById("moveout-deposit-val").textContent = formatInr(settlement.security_deposit);
    document.getElementById("moveout-dues-val").textContent = formatInr(settlement.unpaid_dues);
    const banner = document.getElementById("moveout-net-banner");
    const lbl = document.getElementById("moveout-net-label");
    const amt = document.getElementById("moveout-net-amount");
    const hasPayable = Number(settlement.net_payable || 0) > 0;
    banner?.classList.toggle("is-payable", hasPayable);
    lbl.textContent = hasPayable ? "Net Balance Payable by Student" : "Net Refund to Student";
    amt.textContent = formatInr(hasPayable ? settlement.net_payable : settlement.net_refund);
  }

  async function refreshMoveoutPreview(boarderId) {
    const deductions = Number(document.getElementById("moveout-deductions-input")?.value || 0);
    const res = await fetchBoarderSettlement(boarderId, deductions);
    state.moveoutBoarder = res.boarder;
    document.getElementById("moveout-boarder-meta").textContent =
      `${res.boarder.name} • Room ${res.boarder.room_no} (+91 ${res.boarder.phone})`;
    renderMoveoutPreview(res.settlement);
  }

  document.getElementById("boarder-moveout-btn")?.addEventListener("click", async () => {
    if (!state.editingBoarderId) {
      return;
    }
    try {
      document.getElementById("moveout-deductions-input").value = "0";
      document.getElementById("moveout-note-input").value = "";
      document.getElementById("moveout-date-input").value = new Date().toISOString().slice(0, 10);
      document.getElementById("moveout-settle-dues-checkbox").checked = true;
      await refreshMoveoutPreview(state.editingBoarderId);
      moveoutModal?.classList.add("is-open");
      moveoutModal?.setAttribute("aria-hidden", "false");
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  document.getElementById("moveout-deductions-input")?.addEventListener("input", () => {
    if (state.editingBoarderId) {
      refreshMoveoutPreview(state.editingBoarderId).catch(() => {});
    }
  });

  document.getElementById("moveout-settlement-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!state.editingBoarderId) {
      return;
    }
    const finalizeBtn = document.getElementById("finalize-moveout-btn");
    finalizeBtn.disabled = true;
    try {
      const res = await moveoutBoarder(state.editingBoarderId, {
        moveout_date: document.getElementById("moveout-date-input").value,
        extra_deductions: Number(document.getElementById("moveout-deductions-input").value || 0),
        deposit_note: document.getElementById("moveout-note-input").value.trim(),
        settle_pending_bills: document.getElementById("moveout-settle-dues-checkbox").checked,
      });
      state.moveoutBoarder = res.boarder;
      state.moveoutSettlement = res.settlement;
      renderMoveoutPreview(res.settlement);
      clearAllDisplayCaches();
      showToast(res.message || "Move-out finalized.", "success");
      await loadRoomsAndBoarders();
      await loadMonthlyLedger(state.selectedMonth, state.ledgerPage);
      resetBoarderForm();
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      finalizeBtn.disabled = false;
    }
  });

  document.getElementById("moveout-pdf-btn")?.addEventListener("click", async () => {
    if (!state.moveoutBoarder || !state.moveoutSettlement) {
      return;
    }
    try {
      const filename = await downloadSettlementReceiptPdf(
        state.moveoutBoarder,
        state.moveoutSettlement,
        state.pgName
      );
      showToast(`Downloaded ${filename}`, "success");
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  document.getElementById("boarder-settlement-pdf-btn")?.addEventListener("click", async () => {
    if (!state.editingBoarderId) {
      return;
    }
    try {
      const res = await fetchBoarderSettlement(state.editingBoarderId, 0);
      const filename = await downloadSettlementReceiptPdf(res.boarder, res.settlement, state.pgName);
      showToast(`Downloaded ${filename}`, "success");
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  // Audit Logs Modal
  const auditModal = document.getElementById("audit-modal");
  const closeAuditModal = () => {
    auditModal?.classList.remove("is-open");
    auditModal?.setAttribute("aria-hidden", "true");
  };
  document.getElementById("open-audit-modal-btn")?.addEventListener("click", () => {
    auditModal?.classList.add("is-open");
    auditModal?.setAttribute("aria-hidden", "false");
    loadAuditLogs(1);
  });
  document.getElementById("close-audit-modal-btn")?.addEventListener("click", closeAuditModal);
  auditModal?.addEventListener("click", (event) => {
    if (event.target === auditModal) {
      closeAuditModal();
    }
  });
  document.getElementById("audit-filter-search")?.addEventListener(
    "input",
    debounce(() => loadAuditLogs(1), 300)
  );
  ["audit-filter-action", "audit-filter-month", "audit-filter-start", "audit-filter-end"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => loadAuditLogs(1));
  });
  document.getElementById("audit-prev-btn")?.addEventListener("click", () => {
    if (state.auditPage > 1) {
      loadAuditLogs(state.auditPage - 1);
    }
  });
  document.getElementById("audit-next-btn")?.addEventListener("click", () => {
    if (state.auditPage < state.auditTotalPages) {
      loadAuditLogs(state.auditPage + 1);
    }
  });

  // Maintenance Tickets Modal
  const ticketsModal = document.getElementById("tickets-modal");
  const closeTicketsModal = () => {
    ticketsModal?.classList.remove("is-open");
    ticketsModal?.setAttribute("aria-hidden", "true");
  };
  document.getElementById("open-tickets-modal-btn")?.addEventListener("click", () => {
    ticketsModal?.classList.add("is-open");
    ticketsModal?.setAttribute("aria-hidden", "false");
    loadAdminTickets(1);
  });
  document.getElementById("close-tickets-modal-btn")?.addEventListener("click", closeTicketsModal);
  ticketsModal?.addEventListener("click", (event) => {
    if (event.target === ticketsModal) {
      closeTicketsModal();
    }
  });
  document.getElementById("ticket-filter-search")?.addEventListener(
    "input",
    debounce(() => loadAdminTickets(1), 300)
  );
  ["ticket-filter-floor", "ticket-filter-status"].forEach((id) => {
    document.getElementById(id)?.addEventListener("change", () => loadAdminTickets(1));
  });
  document.getElementById("tickets-prev-btn")?.addEventListener("click", () => {
    if (state.ticketPage > 1) {
      loadAdminTickets(state.ticketPage - 1);
    }
  });
  document.getElementById("tickets-next-btn")?.addEventListener("click", () => {
    if (state.ticketPage < state.ticketTotalPages) {
      loadAdminTickets(state.ticketPage + 1);
    }
  });
  document.getElementById("admin-tickets-list")?.addEventListener("click", async (event) => {
    const btn = event.target.closest("[data-save-ticket]");
    if (!btn) {
      return;
    }
    const card = btn.closest(".ticket-card");
    const ticketId = Number(btn.dataset.saveTicket);
    const status = card?.querySelector("[data-ticket-status]")?.value || "OPEN";
    const admin_note = card?.querySelector("[data-ticket-note]")?.value.trim() || "";
    btn.disabled = true;
    try {
      await updateAdminTicket(ticketId, { status, admin_note });
      showToast(`Ticket #${ticketId} updated to ${status}.`, "success");
      await loadAdminTickets(state.ticketPage);
    } catch (error) {
      showToast(error.message, "error");
      btn.disabled = false;
    }
  });

  // Expenses Modal
  const expModal = document.getElementById("expenses-modal");
  const closeExpModal = () => {
    expModal?.classList.remove("is-open");
    expModal?.setAttribute("aria-hidden", "true");
  };
  document.getElementById("open-expenses-modal-btn")?.addEventListener("click", () => {
    expModal?.classList.add("is-open");
    expModal?.setAttribute("aria-hidden", "false");
  });
  document.getElementById("close-expenses-modal-btn")?.addEventListener("click", closeExpModal);
  expModal?.addEventListener("click", (event) => {
    if (event.target === expModal) {
      closeExpModal();
    }
  });

  document.getElementById("expense-add-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const payload = {
      expense_month: state.selectedMonth,
      category: document.getElementById("expense-category-select").value,
      description: document.getElementById("expense-desc-input").value.trim(),
      amount: Number(document.getElementById("expense-amount-input").value),
    };
    try {
      await createExpense(payload);
      document.getElementById("expense-add-form").reset();
      showToast("Expense recorded.", "success");
      await loadMonthlyLedger(state.selectedMonth);
    } catch (error) {
      showToast(error.message, "error");
    }
  });

  document.getElementById("expenses-list")?.addEventListener("click", async (event) => {
    const btn = event.target.closest("[data-delete-expense]");
    if (!btn) {
      return;
    }
    try {
      await deleteExpense(Number(btn.dataset.deleteExpense));
      showToast("Expense removed.", "info");
      await loadMonthlyLedger(state.selectedMonth);
    } catch (error) {
      showToast(error.message, "error");
    }
  });
}

function updateNavTicketsBadge(openCount) {
  state.openTicketsCount = Number(openCount || 0);
  const lbl = document.getElementById("nav-tickets-label");
  if (lbl) {
    lbl.textContent = state.openTicketsCount > 0 ? `Tickets (${state.openTicketsCount})` : "Tickets";
  }
}

function applyAdminBootstrapData(data) {
  if (!data) {
    return;
  }
  if (data.config) {
    state.enableOnlinePayment = Boolean(data.config.ENABLE_ONLINE_PAYMENT);
    if (data.config.PG_NAME) {
      state.pgName = data.config.PG_NAME;
      document.getElementById("admin-pg-name").textContent = data.config.PG_NAME;
    }
  }
  if (data.payments_config) {
    state.enableUpiUtr = Boolean(data.payments_config.enable_upi_utr);
    state.upiIds = Array.isArray(data.payments_config.upi_ids) ? data.payments_config.upi_ids : [];
    const onlineSection = document.getElementById("online-payment-controls");
    if (onlineSection) {
      onlineSection.classList.toggle("is-hidden", !state.enableUpiUtr);
    }
    const markUpiSelect = document.getElementById("mark-paid-upi-select");
    const markUpiWrap = document.getElementById("mark-paid-upi-wrap");
    if (markUpiSelect && markUpiWrap) {
      markUpiSelect.innerHTML = "";
      state.upiIds.forEach((id) => {
        const opt = document.createElement("option");
        opt.value = id;
        opt.textContent = id;
        markUpiSelect.appendChild(opt);
      });
      markUpiWrap.classList.toggle("is-hidden", state.upiIds.length === 0);
    }
  }

  state.rooms = data.rooms || [];
  state.boarders = data.boarders || [];
  state.allBoarders = data.all_boarders || data.boarders || [];
  state.bills = data.items || data.bills || [];
  state.ledgerTotal = Number(data.total ?? state.bills.length);
  state.ledgerTotalPages = Number(data.total_pages || 1);
  state.monthAllBills = data.month_room_bills || state.bills;
  state.expenses = data.expenses || [];
  state.summary = data.summary || state.summary;

  if (data.pending_upi_count !== undefined) {
    state.pendingUpiTotal = Number(data.pending_upi_count || 0);
  }
  if (data.open_tickets_count !== undefined) {
    updateNavTicketsBadge(data.open_tickets_count);
  }

  renderRoomFilterOptions();
  renderRoomUtilityInputs();
  renderModalBoardersList();
  populateModalRoomSelect();
  renderKpis();
  renderLedgerTable();
  renderExpensesList();
  syncRoomUtilityInputsFromBills();
  renderPendingUpiQueue();
}

function setAdminSkeletonLoading(isLoading) {
  ["kpi-total-due", "kpi-collected", "kpi-pending", "kpi-food-count"].forEach((id) => {
    document.getElementById(id)?.classList.toggle("is-loading-skeleton", isLoading);
  });
  const tbody = document.getElementById("ledger-tbody");
  if (!tbody || !isLoading) {
    return;
  }
  document.getElementById("ledger-table-wrap")?.classList.remove("is-hidden");
  document.getElementById("ledger-empty")?.classList.add("is-hidden");
  tbody.innerHTML = Array.from({ length: 5 })
    .map(
      () => `
      <tr class="skeleton-row" aria-hidden="true">
        <td><span class="skeleton-line skeleton-line-sm"></span></td>
        <td><span class="skeleton-line"></span></td>
        <td class="num-col"><span class="skeleton-line skeleton-line-sm"></span></td>
        <td class="num-col"><span class="skeleton-line skeleton-line-sm"></span></td>
        <td class="num-col"><span class="skeleton-line skeleton-line-sm"></span></td>
        <td class="num-col"><span class="skeleton-line skeleton-line-sm"></span></td>
        <td class="num-col"><span class="skeleton-line skeleton-line-sm"></span></td>
        <td><span class="skeleton-line skeleton-line-sm"></span></td>
        <td><span class="skeleton-line skeleton-line-sm"></span></td>
      </tr>`
    )
    .join("");
}

function showAdminLoadError(message) {
  const banner = document.getElementById("admin-load-error");
  const msgEl = document.getElementById("admin-load-error-msg");
  if (msgEl && message) {
    msgEl.textContent = message;
  }
  banner?.classList.remove("is-hidden");
}

function hideAdminLoadError() {
  document.getElementById("admin-load-error")?.classList.add("is-hidden");
}

async function fetchInitialAdminData(hasCachedData) {
  const syncBadge = document.getElementById("admin-sync-badge");
  hideAdminLoadError();
  if (!hasCachedData) {
    setAdminSkeletonLoading(true);
  }
  syncBadge?.classList.remove("is-hidden");

  try {
    const fresh = await fetchAdminBootstrap(state.selectedMonth, {
      page: 1,
      limit: state.ledgerLimit,
    });
    setAdminSkeletonLoading(false);
    applyAdminBootstrapData(fresh);
    writeDisplayCache("admin", "admin", state.selectedMonth, fresh);
    if (Number(fresh.pending_upi_count || 0) > 0) {
      await loadPendingUpiPayments(1);
    }
  } catch (error) {
    // Fallback cleanly to legacy endpoints if bootstrap route is unavailable
    try {
      const [config, payCfg] = await Promise.all([fetchConfig(), fetchPaymentsConfig()]);
      state.enableOnlinePayment = Boolean(config.ENABLE_ONLINE_PAYMENT);
      state.enableUpiUtr = Boolean(payCfg.enable_upi_utr);
      state.upiIds = Array.isArray(payCfg.upi_ids) ? payCfg.upi_ids : [];
      if (config.PG_NAME) {
        state.pgName = config.PG_NAME;
        document.getElementById("admin-pg-name").textContent = config.PG_NAME;
      }
      await Promise.all([
        loadRoomsAndBoarders(),
        loadMonthlyLedger(state.selectedMonth),
        loadPendingUpiPayments(1),
      ]);
      setAdminSkeletonLoading(false);
    } catch (fallbackErr) {
      setAdminSkeletonLoading(false);
      if (!hasCachedData) {
        const tbody = document.getElementById("ledger-tbody");
        if (tbody) {
          tbody.innerHTML = "";
        }
        const countEl = document.getElementById("ledger-count-label");
        if (countEl) {
          countEl.textContent = "Unable to load ledger";
        }
        showAdminLoadError(error.message || fallbackErr.message);
      }
      showToast(error.message || fallbackErr.message, "error");
    }
  } finally {
    syncBadge?.classList.add("is-hidden");
  }
}

async function initAdminDashboard() {
  if (!ensureAdminSession()) {
    return;
  }

  initIcons();
  initTiltEffects();
  initPwaInstall();
  populateBillingMonthSelects();

  bindEvents();
  document.getElementById("admin-retry-btn")?.addEventListener("click", () => {
    fetchInitialAdminData(false);
  });

  const cached = readDisplayCache("admin", "admin", state.selectedMonth);
  const hasCached = Boolean(cached?.data);
  if (hasCached) {
    applyAdminBootstrapData(cached.data);
  }
  await fetchInitialAdminData(hasCached);

  window.setInterval(() => {
    if (document.visibilityState === "visible") {
      loadPendingUpiPayments(state.pendingUpiPage);
    }
  }, 60000);
}

document.addEventListener("DOMContentLoaded", initAdminDashboard);

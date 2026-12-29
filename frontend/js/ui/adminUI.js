// Manages Admin Dashboard rendering, WhatsApp smart-paste, expenses, CSV export, and modals.
// Fetches all live data via js/api/*.js and reuses PWA/3D helpers from effects3d.js.
import { fetchConfig } from "../api/authApi.js";
import {
  createBoarder,
  deactivateBoarder,
  fetchBoarders,
  fetchRooms,
  updateBoarder,
} from "../api/boarderApi.js";
import {
  createExpense,
  deleteExpense,
  exportMonthlyCsv,
  fetchExpenses,
  fetchGroupSummary,
  fetchMonthlyBills,
  generateMonthlyBills,
  markBillPaid,
  markBillPending,
} from "../api/billApi.js";
import { initIcons, initPwaInstall, initTiltEffects, showToast } from "./effects3d.js";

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
  rooms: [],
  boarders: [],
  bills: [],
  expenses: [],
  summary: {
    total_due: 0,
    collected: 0,
    pending: 0,
    food_opt_in_count: 0,
    overdue_count: 0,
    total_expenses: 0,
    net_profit: 0,
    total_bills: 0,
  },
  selectedMonth: getDefaultBillingMonth(),
  enableOnlinePayment: false,
  editingBoarderId: null,
  activeUtilityFloor: "Ground Floor",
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
    pending,
    food_opt_in_count,
    overdue_count,
    total_expenses,
    net_profit,
    total_bills,
  } = state.summary;

  document.getElementById("kpi-total-due").textContent = formatInr(total_due);
  document.getElementById("kpi-collected").textContent = formatInr(collected);
  document.getElementById("kpi-pending").textContent = formatInr(pending);
  document.getElementById("kpi-pending-meta").textContent =
    overdue_count > 0 ? `${overdue_count} overdue bill(s)` : "Awaiting boarder payment";
  document.getElementById("kpi-food-count").textContent = String(food_opt_in_count || 0);
  document.getElementById("kpi-food-meta").textContent =
    total_bills > 0 ? `Out of ${total_bills} billed boarder(s)` : "No bills generated for month";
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
    const matches =
      state.activeUtilityFloor === "ALL" || row.dataset.floor === state.activeUtilityFloor;
    row.classList.toggle("is-hidden", !matches);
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
  const foodRateInput = document.getElementById("food-rate-input");
  const sampleFoodBill = state.bills.find((b) => b.food_opt_in && Number(b.food_charge || 0) > 0);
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
    const roomBills = state.bills.filter((b) => String(b.room_no || "") === roomNo);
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
      }
      if (waterInput) {
        waterInput.value = String(totalWater);
        waterInput.disabled = allPaid;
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
      }
      if (waterInput) {
        waterInput.value = "";
        waterInput.disabled = false;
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

function getFilteredBills() {
  const search = (document.getElementById("filter-search")?.value || "").trim().toLowerCase();
  const floorFilter = document.getElementById("filter-floor")?.value || "ALL";
  const roomFilter = document.getElementById("filter-room")?.value || "ALL";
  const statusFilter = document.getElementById("filter-status")?.value || "ALL";
  const foodFilter = document.getElementById("filter-food")?.value || "ALL";

  return state.bills.filter((bill) => {
    if (search) {
      const nameMatch = String(bill.boarder_name || "").toLowerCase().includes(search);
      const phoneMatch = String(bill.boarder_phone || "").toLowerCase().includes(search);
      if (!nameMatch && !phoneMatch) {
        return false;
      }
    }
    if (floorFilter !== "ALL" && String(bill.floor || "") !== floorFilter) {
      return false;
    }
    if (roomFilter !== "ALL" && String(bill.room_no) !== roomFilter) {
      return false;
    }
    if (statusFilter !== "ALL" && String(bill.status).toUpperCase() !== statusFilter) {
      return false;
    }
    if (foodFilter === "OPT_IN" && !bill.food_opt_in) {
      return false;
    }
    if (foodFilter === "OPT_OUT" && bill.food_opt_in) {
      return false;
    }
    return true;
  });
}

function renderLedgerTable() {
  const tbody = document.getElementById("ledger-tbody");
  const emptyBox = document.getElementById("ledger-empty");
  const tableWrap = document.getElementById("ledger-table-wrap");
  const countEl = document.getElementById("ledger-count-label");
  if (!tbody || !emptyBox || !tableWrap) {
    return;
  }

  const rows = getFilteredBills();
  if (countEl) {
    countEl.textContent = `Showing ${rows.length} of ${state.bills.length} bill(s) for ${state.selectedMonth}`;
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
      const isPaid = String(bill.status).toUpperCase() === "PAID";
      const isOverdue = Boolean(bill.is_overdue) && !isPaid;
      const prevDue = Number(bill.previous_due || 0);

      const foodCell = bill.food_opt_in
        ? `<span class="tabular-nums">${formatInr(bill.food_charge)}</span>`
        : `<span class="status-pill status-neutral tabular-nums">₹0 Off</span>`;

      const statusBadge = isPaid
        ? `<span class="status-pill status-paid"><i data-lucide="check-circle-2" class="icon-sm"></i><span>PAID</span></span>`
        : isOverdue
          ? `<span class="status-pill status-overdue"><i data-lucide="alert-triangle" class="icon-sm"></i><span>OVERDUE</span></span>`
          : `<span class="status-pill status-pending"><i data-lucide="clock" class="icon-sm"></i><span>PENDING</span></span>`;

      const totalSub = prevDue > 0 ? `<div class="boarder-cell-sub tabular-nums">+${formatInr(prevDue)} prev due</div>` : "";
      const utrSub = !isPaid && bill.transaction_ref ? `<div class="boarder-cell-sub tabular-nums">UTR: ${escapeHtml(bill.transaction_ref)}</div>` : "";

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
             <span>${state.enableOnlinePayment ? "Mark Paid" : "Cash Paid"}</span>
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
          <td data-label="Boarder">
            <div class="boarder-cell-name">${escapeHtml(bill.boarder_name)}</div>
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

async function loadMonthlyLedger(month) {
  state.selectedMonth = month;
  const topMonth = document.getElementById("top-month-input");
  const genMonth = document.getElementById("gen-month-input");
  if (topMonth && topMonth.value !== month) {
    topMonth.value = month;
  }
  if (genMonth && genMonth.value !== month) {
    genMonth.value = month;
  }

  try {
    const [billsRes, expensesRes] = await Promise.all([
      fetchMonthlyBills(month),
      fetchExpenses(month),
    ]);
    state.bills = billsRes.bills || [];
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
  const [roomsRes, boardersRes] = await Promise.all([fetchRooms(), fetchBoarders(false)]);
  state.rooms = roomsRes.rooms || [];
  state.boarders = boardersRes.boarders || [];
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

  if (!state.boarders.length) {
    listEl.innerHTML = '<p class="form-hint">No active boarders found.</p>';
    return;
  }

  listEl.innerHTML = state.boarders
    .map((b) => {
      const selectedClass = state.editingBoarderId === b.id ? "is-selected" : "";
      const foodBadge = b.food_opt_in
        ? '<span class="status-pill badge-emerald">Food: Yes</span>'
        : '<span class="status-pill status-neutral">Food: No</span>';

      return `
        <div class="boarder-item-card ${selectedClass}">
          <div>
            <div class="boarder-cell-name">${escapeHtml(b.name)}</div>
            <div class="boarder-cell-sub tabular-nums">Room ${escapeHtml(b.room_no)} • ${escapeHtml(b.phone)}</div>
          </div>
          <div class="row-actions">
            ${foodBadge}
            <button type="button" class="btn-3d btn-secondary-3d btn-sm-3d" data-edit-boarder="${b.id}">
              <i data-lucide="pencil"></i>
              <span>Edit</span>
            </button>
          </div>
        </div>
      `;
    })
    .join("");

  initIcons();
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
  document.getElementById("boarder-form-title").textContent = "Add New Boarder";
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
  document.getElementById("boarder-save-label").textContent = "Add Boarder";
  renderModalBoardersList();
}

function loadBoarderIntoForm(boarderId) {
  const boarder = state.boarders.find((b) => Number(b.id) === Number(boarderId));
  if (!boarder) {
    return;
  }

  state.editingBoarderId = Number(boarder.id);
  document.getElementById("boarder-form-title").textContent = `Edit ${boarder.name}`;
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

  document.getElementById("boarder-deactivate-btn").classList.remove("is-hidden");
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
    window.sessionStorage.clear();
    window.location.href = "index.html";
  });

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
    renderLedgerTable();
  });

  ["filter-search", "filter-room", "filter-status", "filter-food"].forEach((id) => {
    const el = document.getElementById(id);
    el?.addEventListener(id === "filter-search" ? "input" : "change", renderLedgerTable);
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
    btn.disabled = true;
    try {
      const mode = state.enableOnlinePayment ? "UPI" : "CASH";
      await markBillPaid(billId, mode);
      showToast("Bill marked as PAID.", "success");
      await loadMonthlyLedger(state.selectedMonth);
    } catch (error) {
      showToast(error.message, "error");
      btn.disabled = false;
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
    return state.bills.filter((b) => {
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
          ? "All Boarders Sent!"
          : "No Boarders in Queue";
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
    const bill = state.bills.find((b) => Number(b.id) === Number(billId));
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
      await exportMonthlyCsv(state.selectedMonth);
      showToast(`Exported CSV for ${state.selectedMonth}.`, "success");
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
      name: document.getElementById("boarder-name-input").value.trim(),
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
        showToast("Boarder updated successfully.", "success");
      } else {
        await createBoarder(payload);
        showToast("New boarder added successfully.", "success");
      }
      await loadRoomsAndBoarders();
      await loadMonthlyLedger(state.selectedMonth);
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
      showToast("Boarder deactivated.", "info");
      await loadRoomsAndBoarders();
      await loadMonthlyLedger(state.selectedMonth);
      resetBoarderForm();
    } catch (error) {
      showToast(error.message, "error");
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

async function initAdminDashboard() {
  if (!ensureAdminSession()) {
    return;
  }

  initIcons();
  initTiltEffects();
  initPwaInstall();
  populateBillingMonthSelects();

  bindEvents();

  try {
    const config = await fetchConfig();
    state.enableOnlinePayment = Boolean(config.ENABLE_ONLINE_PAYMENT);
    if (config.PG_NAME) {
      document.getElementById("admin-pg-name").textContent = config.PG_NAME;
    }
    const onlineSection = document.getElementById("online-payment-controls");
    if (onlineSection) {
      onlineSection.classList.toggle("is-hidden", !state.enableOnlinePayment);
    }
  } catch {
    state.enableOnlinePayment = false;
  }

  try {
    await loadRoomsAndBoarders();
    await loadMonthlyLedger(state.selectedMonth);
  } catch (error) {
    showToast(error.message, "error");
  }
}

document.addEventListener("DOMContentLoaded", initAdminDashboard);

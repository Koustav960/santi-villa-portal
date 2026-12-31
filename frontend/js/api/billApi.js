// Encapsulates billing, WhatsApp parsing, CSV export, expenses, and payment fetch() calls.
// Delegates AbortController timeouts, Bearer auth headers, and 401 redirect to httpClient.js.
import { API_BASE_URL } from "../config.js";
import { COLD_START_TIMEOUT_MS, fetchWithTimeout, requestJson } from "./httpClient.js";

export function generateMonthlyBills(payload) {
  return requestJson("/bills/generate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function parseWhatsAppUtilities(electricText, waterText) {
  return requestJson("/bills/parse-whatsapp", {
    method: "POST",
    body: JSON.stringify({ electric_text: electricText, water_text: waterText }),
  });
}

export function fetchMonthlyBills(
  month,
  { page = 1, limit = 20, status = "ALL", floor = "ALL", room = "ALL", food = "ALL", search = "" } = {}
) {
  const params = new URLSearchParams({
    month,
    page: String(page),
    limit: String(limit),
    status: status || "ALL",
    floor: floor || "ALL",
    room: room || "ALL",
    food: food || "ALL",
  });
  if (search) {
    params.set("search", search);
  }
  return requestJson(`/bills?${params.toString()}`, { method: "GET" });
}

export function fetchGroupSummary(month, floor = "ALL", compact = false) {
  const query = new URLSearchParams({ month, floor, compact: String(compact) }).toString();
  return requestJson(`/bills/group-summary?${query}`, { method: "GET" });
}

export async function exportMonthlyCsv(
  month,
  { status = "ALL", floor = "ALL", room = "ALL", food = "ALL", search = "" } = {}
) {
  const token = window.sessionStorage.getItem("sv_token");
  const params = new URLSearchParams({
    month,
    status: status || "ALL",
    floor: floor || "ALL",
    room: room || "ALL",
    food: food || "ALL",
  });
  if (search) {
    params.set("search", search);
  }
  const response = await fetchWithTimeout(`${API_BASE_URL}/bills/export?${params.toString()}`, {
    method: "GET",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  }, COLD_START_TIMEOUT_MS);

  if (response.status === 401) {
    window.sessionStorage.clear();
    window.location.href = "index.html";
    throw new Error("Session expired. Please sign in again.");
  }
  if (!response.ok) {
    throw new Error(`Export failed (${response.status})`);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `santi-villa-bills-${month}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function fetchPaymentsConfig() {
  return requestJson("/payments/config", { method: "GET" });
}

export function submitStudentUpiUtr(payload) {
  return requestJson("/payments/upi-submit", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchPendingUpiPayments({ page = 1, limit = 20 } = {}) {
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  return requestJson(`/payments/pending?${params.toString()}`, { method: "GET" });
}

export function fetchPaymentProof(paymentId) {
  return requestJson(`/payments/${paymentId}/proof`, { method: "GET" });
}

export function approveUpiPayment(paymentId, adminNote = "") {
  return requestJson(`/payments/${paymentId}/approve`, {
    method: "POST",
    body: JSON.stringify({ admin_note: adminNote }),
  });
}

export function rejectUpiPayment(paymentId, adminNote) {
  return requestJson(`/payments/${paymentId}/reject`, {
    method: "POST",
    body: JSON.stringify({ admin_note: adminNote }),
  });
}

export function markBillPaid(billId, payloadOrMode = "CASH", transactionRef = null) {
  const bodyPayload =
    typeof payloadOrMode === "object" && payloadOrMode !== null
      ? payloadOrMode
      : { payment_mode: payloadOrMode, transaction_ref: transactionRef };
  return requestJson(`/payments/${billId}/mark-paid`, {
    method: "PATCH",
    body: JSON.stringify(bodyPayload),
  });
}

export function markBillPending(billId) {
  return requestJson(`/payments/${billId}/mark-pending`, {
    method: "PATCH",
  });
}

export function submitBillUtr(billId, transactionRef) {
  return requestJson(`/payments/${billId}/submit-utr`, {
    method: "POST",
    body: JSON.stringify({ transaction_ref: transactionRef }),
  });
}

export function fetchStudentBills(
  boarderId,
  { page = 1, limit = 10, status = "ALL", search = "" } = {}
) {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit),
    status: status || "ALL",
  });
  if (search) {
    params.set("search", search);
  }
  return requestJson(`/bills/student/${boarderId}?${params.toString()}`, { method: "GET" });
}

export function fetchAdminBootstrap(
  month,
  { page = 1, limit = 20, status = "ALL", floor = "ALL", room = "ALL", food = "ALL", search = "" } = {}
) {
  const params = new URLSearchParams({
    month: month || "",
    page: String(page),
    limit: String(limit),
    status: status || "ALL",
    floor: floor || "ALL",
    room: room || "ALL",
    food: food || "ALL",
  });
  if (search) {
    params.set("search", search);
  }
  return requestJson(`/admin/bootstrap?${params.toString()}`, {
    method: "GET",
    timeoutMs: COLD_START_TIMEOUT_MS,
  });
}

export function fetchStudentBootstrap({
  page = 1,
  limit = 10,
  status = "ALL",
  search = "",
  ticket_page = 1,
  ticket_status = "ALL",
} = {}) {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit),
    status: status || "ALL",
    ticket_page: String(ticket_page),
    ticket_status: ticket_status || "ALL",
  });
  if (search) {
    params.set("search", search);
  }
  return requestJson(`/student/bootstrap?${params.toString()}`, {
    method: "GET",
    timeoutMs: COLD_START_TIMEOUT_MS,
  });
}

export function fetchExpenses(month) {
  const query = new URLSearchParams({ month }).toString();
  return requestJson(`/bills/expenses?${query}`, { method: "GET" });
}

export function createExpense(payload) {
  return requestJson("/bills/expenses", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function deleteExpense(expenseId) {
  return requestJson(`/bills/expenses/${expenseId}`, {
    method: "DELETE",
  });
}

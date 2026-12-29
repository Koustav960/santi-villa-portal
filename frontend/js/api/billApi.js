// Encapsulates billing, WhatsApp parsing, CSV export, expenses, and payment fetch() calls.
// Attaches signed Bearer token headers and handles 401 session expiration cleanly.
import { API_BASE_URL } from "../config.js";

async function requestJson(endpoint, options = {}) {
  const token = window.sessionStorage.getItem("sv_token");
  const authHeaders = token ? { Authorization: `Bearer ${token}` } : {};

  const response = await fetch(`${API_BASE_URL}${endpoint}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...authHeaders,
      ...(options.headers || {}),
    },
  });

  if (response.status === 401) {
    window.sessionStorage.clear();
    window.location.href = "index.html";
    throw new Error("Session expired. Please sign in again.");
  }

  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (!response.ok) {
    throw new Error(data.error || data.message || `Request failed (${response.status})`);
  }

  return data;
}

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

export function fetchMonthlyBills(month) {
  const query = new URLSearchParams({ month }).toString();
  return requestJson(`/bills?${query}`, { method: "GET" });
}

export function fetchGroupSummary(month, floor = "ALL", compact = false) {
  const query = new URLSearchParams({ month, floor, compact: String(compact) }).toString();
  return requestJson(`/bills/group-summary?${query}`, { method: "GET" });
}

export async function exportMonthlyCsv(month) {
  const token = window.sessionStorage.getItem("sv_token");
  const query = new URLSearchParams({ month }).toString();
  const response = await fetch(`${API_BASE_URL}/bills/export?${query}`, {
    method: "GET",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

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

export function markBillPaid(billId, paymentMode = "CASH", transactionRef = null) {
  return requestJson(`/payments/${billId}/mark-paid`, {
    method: "PATCH",
    body: JSON.stringify({ payment_mode: paymentMode, transaction_ref: transactionRef }),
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

export function fetchStudentBills(boarderId) {
  return requestJson(`/bills/student/${boarderId}`, { method: "GET" });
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

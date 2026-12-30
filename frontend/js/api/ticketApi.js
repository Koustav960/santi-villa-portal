// Encapsulates Maintenance Ticket fetch() calls for both Student Portal and Admin Dashboard.
// Attaches signed Bearer tokens and delegates pagination/filtering query parameters cleanly.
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

export function createTicket(payload) {
  return requestJson("/tickets", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function fetchMyTickets({ page = 1, limit = 10, status = "ALL", search = "" } = {}) {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit),
    status: status || "ALL",
  });
  if (search) {
    params.set("search", search);
  }
  return requestJson(`/tickets/my?${params.toString()}`, { method: "GET" });
}

export function fetchAdminTickets({ page = 1, limit = 20, status = "ALL", floor = "ALL", search = "" } = {}) {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit),
    status: status || "ALL",
    floor: floor || "ALL",
  });
  if (search) {
    params.set("search", search);
  }
  return requestJson(`/tickets?${params.toString()}`, { method: "GET" });
}

export function updateAdminTicket(ticketId, payload) {
  return requestJson(`/tickets/${ticketId}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

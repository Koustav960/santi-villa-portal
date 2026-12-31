// Encapsulates Maintenance Ticket fetch() calls for both Student Portal and Admin Dashboard.
// Delegates AbortController timeouts, auth headers, and 401 handling to httpClient.js.
import { requestJson } from "./httpClient.js";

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

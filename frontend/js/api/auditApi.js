// Encapsulates Admin Audit Logs fetch() calls with Bearer auth and pagination filters.
// Redirects cleanly on 401 session expiration and propagates server errors.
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

export function fetchAuditLogs({
  page = 1,
  limit = 20,
  action = "ALL",
  month = "",
  start_date = "",
  end_date = "",
  search = "",
} = {}) {
  const params = new URLSearchParams({
    page: String(page),
    limit: String(limit),
    action: action || "ALL",
  });
  if (month) {
    params.set("month", month);
  }
  if (start_date) {
    params.set("start_date", start_date);
  }
  if (end_date) {
    params.set("end_date", end_date);
  }
  if (search) {
    params.set("search", search);
  }
  return requestJson(`/audit-logs?${params.toString()}`, { method: "GET" });
}

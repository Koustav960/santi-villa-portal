// Encapsulates Admin Audit Logs fetch() calls with Bearer auth and pagination filters.
// Delegates AbortController timeouts, auth headers, and 401 handling to httpClient.js.
import { requestJson } from "./httpClient.js";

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

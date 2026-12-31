// Encapsulates rooms and boarders CRUD fetch() requests with Bearer token auth.
// Delegates AbortController timeouts, auth headers, and 401 handling to httpClient.js.
import { requestJson } from "./httpClient.js";

export function fetchRooms() {
  return requestJson("/rooms", { method: "GET" });
}

export function fetchBoarders(includeInactive = false) {
  const query = includeInactive ? "?include_inactive=true" : "";
  return requestJson(`/boarders${query}`, { method: "GET" });
}

export function createBoarder(payload) {
  return requestJson("/boarders", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateBoarder(boarderId, payload) {
  return requestJson(`/boarders/${boarderId}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export function deactivateBoarder(boarderId) {
  return requestJson(`/boarders/${boarderId}`, {
    method: "DELETE",
  });
}

export function fetchBoarderSettlement(boarderId, extraDeductions = 0) {
  const query = new URLSearchParams({ extra_deductions: String(extraDeductions || 0) }).toString();
  return requestJson(`/boarders/${boarderId}/settlement?${query}`, { method: "GET" });
}

export function moveoutBoarder(boarderId, payload) {
  return requestJson(`/boarders/${boarderId}/moveout`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

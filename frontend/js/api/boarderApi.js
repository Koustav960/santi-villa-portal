// Encapsulates rooms and boarders CRUD fetch() requests with Bearer token auth.
// Redirects to login on 401 unauthorized responses and propagates clean error messages.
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

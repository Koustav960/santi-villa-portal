// Encapsulates authentication, runtime config, and student PIN change fetch() requests.
// Exposes clean async helpers for /api/config, logins, and authenticated PIN updates.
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

  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (!response.ok) {
    const message = data.error || data.message || `Request failed (${response.status})`;
    throw new Error(message);
  }

  return data;
}

export function fetchConfig() {
  return requestJson("/config", { method: "GET" });
}

export function adminLogin(username, password) {
  return requestJson("/auth/admin-login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export function studentLogin(phone, pinCode) {
  return requestJson("/auth/student-login", {
    method: "POST",
    body: JSON.stringify({ phone, pin_code: pinCode }),
  });
}

export function changeStudentPin(currentPin, newPin) {
  return requestJson("/auth/change-pin", {
    method: "POST",
    body: JSON.stringify({ current_pin: currentPin, new_pin: newPin }),
  });
}

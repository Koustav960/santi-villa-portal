// Encapsulates authentication, runtime config, and student PIN change fetch() requests.
// Delegates AbortController timeouts and error handling to httpClient.js.
import { COLD_START_TIMEOUT_MS, requestJson } from "./httpClient.js";

export function fetchConfig() {
  return requestJson("/config", {
    method: "GET",
    redirectOn401: false,
    timeoutMs: COLD_START_TIMEOUT_MS,
  });
}

export function adminLogin(username, password) {
  return requestJson("/auth/admin-login", {
    method: "POST",
    redirectOn401: false,
    timeoutMs: COLD_START_TIMEOUT_MS,
    body: JSON.stringify({ username, password }),
  });
}

export function studentLogin(phone, pinCode) {
  return requestJson("/auth/student-login", {
    method: "POST",
    redirectOn401: false,
    timeoutMs: COLD_START_TIMEOUT_MS,
    body: JSON.stringify({ phone, pin_code: pinCode }),
  });
}

export function changeStudentPin(currentPin, newPin) {
  return requestJson("/auth/change-pin", {
    method: "POST",
    redirectOn401: false,
    body: JSON.stringify({ current_pin: currentPin, new_pin: newPin }),
  });
}

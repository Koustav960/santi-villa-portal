// Centralizes fetch() requests with AbortController timeouts, auth headers, and clean errors.
// Prevents hung UI loaders during Render cold starts or flaky mobile connections.
import { API_BASE_URL } from "../config.js";

export const DEFAULT_TIMEOUT_MS = 35000;
export const COLD_START_TIMEOUT_MS = 50000;

export async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const { signal: externalSignal, ...restOptions } = options;
  const controller = new AbortController();
  let timedOut = false;

  const timerId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const forwardAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      window.clearTimeout(timerId);
      controller.abort();
    } else {
      externalSignal.addEventListener("abort", forwardAbort, { once: true });
    }
  }

  try {
    return await fetch(url, { ...restOptions, signal: controller.signal });
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error(
        "Request timed out. The server may be waking up — please tap Retry."
      );
      timeoutErr.code = "TIMEOUT";
      throw timeoutErr;
    }
    if (err?.name === "AbortError") {
      throw err;
    }
    const netErr = new Error(
      "Network connection failed. Check your internet connection and try again."
    );
    netErr.code = "NETWORK";
    throw netErr;
  } finally {
    window.clearTimeout(timerId);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", forwardAbort);
    }
  }
}

export async function requestJson(
  endpoint,
  { timeoutMs = DEFAULT_TIMEOUT_MS, redirectOn401 = true, headers = {}, ...options } = {}
) {
  const token = window.sessionStorage.getItem("sv_token");
  const authHeaders = token ? { Authorization: `Bearer ${token}` } : {};

  const response = await fetchWithTimeout(
    `${API_BASE_URL}${endpoint}`,
    {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...authHeaders,
        ...headers,
      },
    },
    timeoutMs
  );

  if (redirectOn401 && response.status === 401) {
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
    const message = data.error || data.message || `Request failed (${response.status})`;
    const apiErr = new Error(message);
    apiErr.status = response.status;
    throw apiErr;
  }

  return data;
}

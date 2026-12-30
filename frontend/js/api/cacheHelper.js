// Provides safe sessionStorage stale-while-revalidate display caching for instant UI paint.
// Strips sensitive auth tokens/PINs automatically and clears all sv_cache_* entries on logout/mutations.
const CACHE_PREFIX = "sv_cache_v1:";

const SENSITIVE_KEYS = new Set(["token", "pin_code", "password", "current_pin", "new_pin"]);

function sanitizeCacheValue(value) {
  if (Array.isArray(value)) {
    return value.map(sanitizeCacheValue);
  }
  if (value && typeof value === "object") {
    const clean = {};
    Object.entries(value).forEach(([k, v]) => {
      if (!SENSITIVE_KEYS.has(k)) {
        clean[k] = sanitizeCacheValue(v);
      }
    });
    return clean;
  }
  return value;
}

export function buildDisplayCacheKey(role, userId, scopeKey) {
  return `${CACHE_PREFIX}${role}:${userId}:${scopeKey}`;
}

export function readDisplayCache(role, userId, scopeKey) {
  try {
    const raw = window.sessionStorage.getItem(buildDisplayCacheKey(role, userId, scopeKey));
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function writeDisplayCache(role, userId, scopeKey, data) {
  try {
    const safeData = sanitizeCacheValue(data);
    window.sessionStorage.setItem(
      buildDisplayCacheKey(role, userId, scopeKey),
      JSON.stringify({ savedAt: Date.now(), data: safeData })
    );
  } catch {
    // Ignore sessionStorage quota issues cleanly
  }
}

export function clearAllDisplayCaches() {
  try {
    const toRemove = [];
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const k = window.sessionStorage.key(i);
      if (k && k.startsWith("sv_cache_")) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // Ignore storage access errors cleanly
  }
}

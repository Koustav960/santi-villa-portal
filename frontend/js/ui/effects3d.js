// Handles 3D perspective card tilt, toast alerts, tab transitions, and login UI wiring.
// Delegates all authentication network requests to frontend/js/api/authApi.js.
import { adminLogin, fetchConfig, studentLogin } from "../api/authApi.js";
import { clearAllDisplayCaches } from "../api/cacheHelper.js";

export function initIcons() {
  if (window.lucide && typeof window.lucide.createIcons === "function") {
    window.lucide.createIcons();
  }
}

export function initTiltEffects(selector = "[data-tilt]") {
  const supportsFinePointer = window.matchMedia("(pointer: fine)").matches;
  const prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!supportsFinePointer || prefersReducedMotion) {
    return;
  }

  const elements = document.querySelectorAll(selector);
  elements.forEach((el) => {
    const maxDeg = el.dataset.tilt === "stage" ? 5.5 : el.dataset.tilt === "subtle" ? 3.2 : 4.8;
    let rafId = null;

    el.addEventListener("mousemove", (event) => {
      if (rafId) {
        cancelAnimationFrame(rafId);
      }
      rafId = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect();
        const normX = (event.clientX - rect.left) / rect.width;
        const normY = (event.clientY - rect.top) / rect.height;
        const xRatio = normX - 0.5;
        const yRatio = normY - 0.5;
        const rotateX = (-yRatio * maxDeg * 2).toFixed(2);
        const rotateY = (xRatio * maxDeg * 2).toFixed(2);
        el.style.setProperty("--tilt-x", `${rotateX}deg`);
        el.style.setProperty("--tilt-y", `${rotateY}deg`);
        el.style.setProperty("--spot-x", `${(normX * 100).toFixed(1)}%`);
        el.style.setProperty("--spot-y", `${(normY * 100).toFixed(1)}%`);
      });
    });

    el.addEventListener("mouseleave", () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
      }
      el.style.setProperty("--tilt-x", "0deg");
      el.style.setProperty("--tilt-y", "0deg");
    });
  });
}

function getToastContainer() {
  let container = document.getElementById("toast-stack");
  if (!container) {
    container = document.createElement("div");
    container.id = "toast-stack";
    container.className = "toast-stack";
    container.setAttribute("aria-live", "polite");
    document.body.appendChild(container);
  }
  return container;
}

export function showToast(message, type = "info", duration = 3400) {
  const iconMap = {
    success: "check-circle-2",
    error: "alert-circle",
    warning: "alert-triangle",
    info: "info",
  };

  const container = getToastContainer();
  const toast = document.createElement("div");
  toast.className = `toast-3d toast-${type}`;

  const icon = document.createElement("i");
  icon.setAttribute("data-lucide", iconMap[type] || "info");

  const text = document.createElement("span");
  text.textContent = message;

  toast.append(icon, text);
  container.appendChild(toast);
  initIcons();

  requestAnimationFrame(() => {
    toast.classList.add("is-visible");
  });

  window.setTimeout(() => {
    toast.classList.remove("is-visible");
    window.setTimeout(() => toast.remove(), 220);
  }, duration);
}

export function initSegmentedTabs(containerSelector, onSwitch) {
  const container = document.querySelector(containerSelector);
  if (!container) {
    return;
  }

  const buttons = container.querySelectorAll("[data-tab-target]");
  const panels = document.querySelectorAll("[data-tab-panel]");

  buttons.forEach((button, index) => {
    button.addEventListener("click", () => {
      const target = button.dataset.tabTarget;
      container.setAttribute("data-active-index", String(index));

      buttons.forEach((btn) => {
        const isActive = btn === button;
        btn.classList.toggle("is-active", isActive);
        btn.setAttribute("aria-selected", String(isActive));
      });

      panels.forEach((panel) => {
        const matches = panel.dataset.tabPanel === target;
        panel.classList.toggle("is-hidden", !matches);
      });

      if (typeof onSwitch === "function") {
        onSwitch(target);
      }
    });
  });
}

function setButtonLoading(button, isLoading, loadingText) {
  if (!button) {
    return;
  }
  const labelEl = button.querySelector("[data-btn-label]");
  if (isLoading) {
    button.disabled = true;
    button.classList.add("is-loading");
    if (labelEl && !button.dataset.originalLabel) {
      button.dataset.originalLabel = labelEl.textContent;
      labelEl.textContent = loadingText;
    }
    if (!button.querySelector(".btn-spinner")) {
      const spinner = document.createElement("span");
      spinner.className = "btn-spinner";
      button.prepend(spinner);
    }
  } else {
    button.disabled = false;
    button.classList.remove("is-loading");
    const spinner = button.querySelector(".btn-spinner");
    if (spinner) {
      spinner.remove();
    }
    if (labelEl && button.dataset.originalLabel) {
      labelEl.textContent = button.dataset.originalLabel;
    }
  }
}

function showInlineError(message) {
  const banner = document.getElementById("login-error-banner");
  const textEl = document.getElementById("login-error-text");
  if (!banner || !textEl) {
    return;
  }
  textEl.textContent = message;
  banner.classList.remove("is-hidden");
}

function clearInlineError() {
  const banner = document.getElementById("login-error-banner");
  if (banner) {
    banner.classList.add("is-hidden");
  }
}

function initPasswordToggles() {
  const toggles = document.querySelectorAll("[data-toggle-secret]");
  toggles.forEach((toggleBtn) => {
    toggleBtn.addEventListener("click", () => {
      const targetId = toggleBtn.dataset.toggleSecret;
      const input = document.getElementById(targetId);
      if (!input) {
        return;
      }
      const reveal = input.type === "password";
      input.type = reveal ? "text" : "password";
      toggleBtn.setAttribute("aria-label", reveal ? "Hide value" : "Show value");
      toggleBtn.innerHTML = `<i data-lucide="${reveal ? "eye-off" : "eye"}"></i>`;
      initIcons();
    });
  });
}

async function loadRuntimeConfig() {
  const titleEl = document.getElementById("pg-brand-name");
  const modeBadge = document.getElementById("payment-mode-pill");
  if (!titleEl && !modeBadge) {
    return;
  }

  try {
    const config = await fetchConfig();
    if (titleEl && config.PG_NAME) {
      titleEl.textContent = config.PG_NAME;
    }
    if (config.APP_VERSION) {
      applyVersionUpdateState(config.APP_VERSION);
    }
    if (modeBadge) {
      const onlineEnabled = Boolean(config.ENABLE_ONLINE_PAYMENT);
      const upiUtrEnabled = Boolean(config.ENABLE_UPI_UTR);
      modeBadge.className = `status-pill ${onlineEnabled || upiUtrEnabled ? "badge-emerald" : "badge-teal"}`;
      if (onlineEnabled) {
        modeBadge.innerHTML = '<i data-lucide="qr-code" class="icon-sm"></i><span>UPI &amp; Cash Enabled</span>';
      } else if (upiUtrEnabled) {
        modeBadge.innerHTML = '<i data-lucide="banknote" class="icon-sm"></i><span>Cash + UPI UTR Mode</span>';
      } else {
        modeBadge.innerHTML = '<i data-lucide="banknote" class="icon-sm"></i><span>Cash Collection Mode</span>';
      }
      initIcons();
    }
  } catch {
    // Keep default branding if backend server is offline during static preview.
  }
}

function initLoginPage() {
  const loginCard = document.getElementById("login-card");
  if (!loginCard) {
    return;
  }

  loadRuntimeConfig();
  initPasswordToggles();

  initSegmentedTabs("#role-switcher", () => {
    clearInlineError();
  });

  const adminForm = document.getElementById("admin-login-form");
  const studentForm = document.getElementById("student-login-form");

  if (adminForm) {
    adminForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearInlineError();

      const username = document.getElementById("admin-username")?.value.trim() || "";
      const password = document.getElementById("admin-password")?.value || "";
      const submitBtn = document.getElementById("admin-submit-btn");

      if (!username || !password) {
        showInlineError("Please enter both admin username and password.");
        return;
      }

      setButtonLoading(submitBtn, true, "Signing in...");
      try {
        const result = await adminLogin(username, password);
        window.sessionStorage.setItem("sv_role", "admin");
        window.sessionStorage.setItem("sv_token", result.token || "");
        window.sessionStorage.setItem("sv_admin_user", result.username || username);
        showToast("Welcome back! Redirecting to Admin Dashboard...", "success");
        window.setTimeout(() => {
          window.location.href = "admin.html";
        }, 450);
      } catch (error) {
        showInlineError(error.message);
        showToast(error.message, "error");
      } finally {
        setButtonLoading(submitBtn, false);
      }
    });
  }

  if (studentForm) {
    const phoneInput = document.getElementById("student-phone");
    const pinInput = document.getElementById("student-pin");

    [phoneInput, pinInput].forEach((input) => {
      input?.addEventListener("input", () => {
        input.value = input.value.replace(/\D/g, "");
      });
    });

    studentForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      clearInlineError();

      const phone = phoneInput?.value.trim() || "";
      const pinCode = pinInput?.value.trim() || "";
      const submitBtn = document.getElementById("student-submit-btn");

      if (!/^\d{10}$/.test(phone)) {
        showInlineError("Enter a valid 10-digit mobile number.");
        return;
      }
      if (!/^\d{4}$/.test(pinCode)) {
        showInlineError("Enter your 4-digit numeric PIN.");
        return;
      }

      setButtonLoading(submitBtn, true, "Verifying...");
      try {
        const result = await studentLogin(phone, pinCode);
        window.sessionStorage.setItem("sv_role", "student");
        window.sessionStorage.setItem("sv_token", result.token || "");
        window.sessionStorage.setItem("sv_boarder", JSON.stringify(result.boarder));
        showToast(`Signed in as ${result.boarder.name}. Opening your bills...`, "success");
        window.setTimeout(() => {
          window.location.href = "student.html";
        }, 450);
      } catch (error) {
        showInlineError(error.message);
        showToast(error.message, "error");
      } finally {
        setButtonLoading(submitBtn, false);
      }
    });
  }
}

let deferredInstallPrompt = null;

function initAppOpenAnimation() {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return;
  }
  try {
    if (window.sessionStorage.getItem("sv_intro_seen") === "1") {
      return;
    }
    window.sessionStorage.setItem("sv_intro_seen", "1");
  } catch {
    return;
  }

  const splash = document.createElement("div");
  splash.id = "sv-app-splash";
  splash.className = "sv-app-splash";
  splash.setAttribute("aria-hidden", "true");

  const card = document.createElement("div");
  card.className = "sv-splash-card";

  const logoWrap = document.createElement("div");
  logoWrap.className = "sv-splash-logo-wrap";
  const img = document.createElement("img");
  img.src = "assets/santi-villa.png";
  img.alt = "Santi Villa";
  img.className = "sv-splash-logo";
  logoWrap.appendChild(img);

  const title = document.createElement("h2");
  title.className = "sv-splash-title";
  title.textContent = "Santi Villa";

  const meta = document.createElement("div");
  meta.className = "sv-splash-meta";
  const subtitle = document.createElement("span");
  subtitle.textContent = "Smart PG Billing Portal";
  const versionBadge = document.createElement("span");
  versionBadge.className = "credit-version-pill tabular-nums";
  versionBadge.setAttribute("data-app-version", "");
  versionBadge.textContent = "v2.4";
  meta.append(subtitle, versionBadge);

  const credit = document.createElement("div");
  credit.className = "sv-splash-credit";
  credit.textContent = "Crafted by Koustav Sahoo";

  card.append(logoWrap, title, meta, credit);
  splash.appendChild(card);
  document.body.appendChild(splash);

  window.setTimeout(() => {
    splash.classList.add("is-leaving");
    window.setTimeout(() => splash.remove(), 340);
  }, 780);
}

let pendingWaitingWorker = null;
let pendingSwReg = null;
let userTriggeredUpdate = false;
let latestServerVersion = null;

function isValidVersionTag(value) {
  return /^v\d+(?:\.\d+)*$/i.test(String(value || "").trim());
}

function clearUpdateJustRanFlag() {
  try {
    window.sessionStorage.removeItem("sv_just_updated_at");
  } catch {
    // Ignore storage error
  }
}

function didJustRunUpdate() {
  try {
    const ts = Number(window.sessionStorage.getItem("sv_just_updated_at") || 0);
    if (!ts) {
      return false;
    }
    if (Date.now() - ts < 15000) {
      return true;
    }
    window.sessionStorage.removeItem("sv_just_updated_at");
  } catch {
    // Ignore storage error
  }
  return false;
}

async function clearRuntimeCaches() {
  clearAllDisplayCaches();
  if ("caches" in window) {
    try {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((key) => window.caches.delete(key)));
    } catch {
      // Ignore cache API error
    }
  }
}

function forceReloadNow() {
  try {
    window.sessionStorage.setItem("sv_just_updated_at", String(Date.now()));
  } catch {
    // Ignore storage error
  }
  window.location.reload();
}

function showAppUpdateBanner(targetVersion = "") {
  if (didJustRunUpdate()) {
    return;
  }

  const displayVersion = isValidVersionTag(targetVersion)
    ? targetVersion
    : isValidVersionTag(latestServerVersion)
      ? latestServerVersion
      : "Latest";

  const existingBanner = document.getElementById("sv-update-banner");
  if (existingBanner) {
    const existingTitle = existingBanner.querySelector(".sv-update-title");
    if (existingTitle) {
      existingTitle.textContent = `App Update Available (${displayVersion})`;
    }
    return;
  }

  const banner = document.createElement("aside");
  banner.id = "sv-update-banner";
  banner.className = "sv-update-banner";
  banner.setAttribute("role", "alertdialog");
  banner.setAttribute("aria-live", "assertive");
  banner.setAttribute("aria-label", "Mandatory app update available");

  const head = document.createElement("div");
  head.className = "sv-update-head";

  const iconBox = document.createElement("span");
  iconBox.className = "sv-update-icon";
  const ico = document.createElement("i");
  ico.setAttribute("data-lucide", "sparkles");
  iconBox.appendChild(ico);

  const copyWrap = document.createElement("div");
  const titleEl = document.createElement("div");
  titleEl.className = "sv-update-title";
  titleEl.textContent = `App Update Available (${displayVersion})`;
  const subEl = document.createElement("div");
  subEl.className = "sv-update-sub";
  subEl.textContent = "Please update now to use the latest version with new features & fixes.";
  copyWrap.append(titleEl, subEl);
  head.append(iconBox, copyWrap);

  const actions = document.createElement("div");
  actions.className = "sv-update-actions";

  const updateBtn = document.createElement("button");
  updateBtn.type = "button";
  updateBtn.id = "sv-apply-update-btn";
  updateBtn.className = "btn-3d btn-emerald-3d btn-sm-3d btn-block";
  updateBtn.textContent = "Update Now";
  updateBtn.addEventListener("click", async () => {
    userTriggeredUpdate = true;
    updateBtn.disabled = true;
    updateBtn.textContent = "Updating...";

    const versionToSave = isValidVersionTag(targetVersion)
      ? targetVersion
      : isValidVersionTag(latestServerVersion)
        ? latestServerVersion
        : "";
    try {
      if (versionToSave) {
        window.localStorage.setItem("sv_seen_app_version", versionToSave);
      }
      window.sessionStorage.removeItem("sv_update_dismissed");
      window.sessionStorage.setItem("sv_just_updated_at", String(Date.now()));
    } catch {
      // Ignore storage error
    }

    await clearRuntimeCaches();

    const waitingWorker = pendingWaitingWorker || pendingSwReg?.waiting || null;
    if (waitingWorker) {
      waitingWorker.postMessage({ type: "SKIP_WAITING" });
      window.setTimeout(forceReloadNow, 3000);
      return;
    }

    if (pendingSwReg) {
      try {
        await pendingSwReg.update();
        if (pendingSwReg.waiting) {
          pendingSwReg.waiting.postMessage({ type: "SKIP_WAITING" });
          window.setTimeout(forceReloadNow, 3000);
          return;
        }
      } catch {
        // Fallback to reload below
      }
    }

    forceReloadNow();
  });

  actions.append(updateBtn);
  banner.append(head, actions);
  document.body.appendChild(banner);
  initIcons();
}

function applyVersionUpdateState(serverVersion) {
  if (!serverVersion) {
    return;
  }
  latestServerVersion = serverVersion;
  document.querySelectorAll("[data-app-version]").forEach((el) => {
    el.textContent = serverVersion;
  });
  try {
    const prevVersion = window.localStorage.getItem("sv_seen_app_version");
    // Auto-heal any non-version string saved by earlier builds (e.g. "New Version") to stop update loops.
    if (!prevVersion || !isValidVersionTag(prevVersion)) {
      window.localStorage.setItem("sv_seen_app_version", serverVersion);
      return;
    }
    if (prevVersion === serverVersion) {
      clearUpdateJustRanFlag();
      return;
    }
    showAppUpdateBanner(serverVersion);
  } catch {
    // Ignore storage restrictions cleanly
  }
}

function syncVersionBadges() {
  fetchConfig()
    .then((config) => {
      if (config?.APP_VERSION) {
        applyVersionUpdateState(config.APP_VERSION);
      }
    })
    .catch(() => {});
}

export function initPwaInstall() {
  if ("serviceWorker" in navigator) {
    let refreshing = false;

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!userTriggeredUpdate || refreshing) {
        return;
      }
      refreshing = true;
      forceReloadNow();
    });

    navigator.serviceWorker
      .register("/sw.js", { updateViaCache: "none" })
      .then((reg) => {
        pendingSwReg = reg;
        if (reg.waiting && navigator.serviceWorker.controller) {
          pendingWaitingWorker = reg.waiting;
          showAppUpdateBanner(latestServerVersion || "");
        }

        reg.addEventListener("updatefound", () => {
          const nextWorker = reg.installing;
          if (!nextWorker) {
            return;
          }
          nextWorker.addEventListener("statechange", () => {
            if (nextWorker.state === "installed" && navigator.serviceWorker.controller) {
              pendingWaitingWorker = nextWorker;
              showAppUpdateBanner(latestServerVersion || "");
            }
          });
        });

        reg.update().catch(() => {});
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") {
            reg.update().catch(() => {});
          }
        });
      })
      .catch(() => {});
  }

  const installButtons = document.querySelectorAll("[data-install-app]");
  if (!installButtons.length) {
    return;
  }

  const isStandalone =
    window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  const isIos = /iphone|ipad|ipod/i.test(window.navigator.userAgent);

  if (isStandalone) {
    installButtons.forEach((btn) => btn.classList.add("is-hidden"));
    return;
  }

  if (isIos) {
    installButtons.forEach((btn) => btn.classList.remove("is-hidden"));
  }

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredInstallPrompt = event;
    installButtons.forEach((btn) => btn.classList.remove("is-hidden"));
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    installButtons.forEach((btn) => btn.classList.add("is-hidden"));
    showToast("Santi Villa app installed on your device!", "success");
  });

  installButtons.forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (deferredInstallPrompt) {
        deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        if (choice?.outcome === "accepted") {
          deferredInstallPrompt = null;
        }
        return;
      }
      if (isIos) {
        showToast("On iPhone/iPad: tap Share (□↑) then 'Add to Home Screen'.", "info", 5500);
        return;
      }
      showToast("Open browser menu (⋮) and choose 'Install Santi Villa' or 'Add to Home screen'.", "info", 4800);
    });
  });
}

document.addEventListener("DOMContentLoaded", () => {
  initAppOpenAnimation();
  initIcons();
  initTiltEffects();
  initPwaInstall();
  initLoginPage();
  if (!document.getElementById("login-card")) {
    syncVersionBadges();
  }
});

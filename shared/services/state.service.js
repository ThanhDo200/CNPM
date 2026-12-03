import { INITIAL_STATE } from "/shared/data/demo-state.js";
import { icon } from "/shared/ui/icons.js";

const STORAGE_KEY = "hubly-demo-state-v1";
const toastRegion = document.getElementById("toast-region");

function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return structuredClone(INITIAL_STATE);
    const parsed = JSON.parse(saved);
    const restored = { ...structuredClone(INITIAL_STATE), ...parsed, vehicles: [] };
    if (restored.reservation && !Number.isFinite(restored.reservation.expiresAt)) {
      restored.reservation.expiresAt = Date.now() + 5 * 60 * 1000;
    }
    return restored;
  } catch (error) {
    console.error("Không thể đọc dữ liệu demo đã lưu:", error);
    return structuredClone(INITIAL_STATE);
  }
}

export let state = loadState();

export function saveState() {
  try {
    const savedState = { ...state };
    for (const key of [
      "authReady", "authMode", "authError", "authSubmitting", "user", "role",
      "locationStatus", "locationShared", "locationError", "locationRecommendation",
      "roadRoute", "mapRouteStatus", "mapRouteError",
      "trust", "walletBalance", "walletTransactions", "reservation", "trip", "incidents",
      "ownedVehicles", "chargingSessions", "deviceEnrollment",
      "pendingPersonalReserve",
      "dispatches", "dispatchStatus",
      "dispatchDraft",
      "vehicles",
      "walletSubmitting",
    ]) {
      delete savedState[key];
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(savedState));
  } catch (error) {
    console.error("Không thể lưu dữ liệu demo:", error);
    showToast("Không thể lưu thay đổi trên thiết bị này.", "error");
  }
}

export function setState(nextState) {
  state = nextState;
  saveState();
}

export function showToast(message, type = "success") {
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  const text = document.createElement("span");
  text.textContent = message;
  toast.innerHTML = icon(type === "error" ? "alert" : "bolt");
  toast.appendChild(text);
  toastRegion.appendChild(toast);
  window.setTimeout(() => toast.remove(), 3400);
}

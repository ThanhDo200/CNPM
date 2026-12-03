import { STUDENT_NAV, OPERATOR_NAV } from "/shared/data/demo-state.js";
import { state, saveState, showToast } from "/shared/services/state.service.js";
import { restoreSession, signIn, signOut, signUp } from "/shared/services/auth.service.js";
import {
  clearSharedLocation,
  fetchHubs,
  getDevicePosition,
  planRoadRoute,
  recommendNearbyHub,
  saveSharedLocation,
} from "/shared/services/location.service.js";
import { fetchStudentState, fetchWalletTransactions } from "/shared/services/business.client.js";
import { mountRoadMap, updateRoadMapVehicles } from "/shared/services/road-map-ui.service.js";
import { icon } from "/shared/ui/icons.js";
import { activeIncidentCount, formatCountdown } from "/shared/ui/format.js";
import { renderAuthScreen } from "/mobile-app/src/screens/auth.screen.js";
import { renderStudentHome } from "/mobile-app/src/screens/home.screen.js";
import { renderHubs } from "/mobile-app/src/screens/hubs.screen.js";
import { renderTrip } from "/mobile-app/src/screens/trip.screen.js";
import { renderWallet } from "/mobile-app/src/screens/wallet.screen.js";
import { renderOperatorOverview, movingVehicleRow, operatorVehicleRow, activityIncidentRow } from "/admin-web/src/pages/overview.page.js";
import { renderDispatch } from "/admin-web/src/pages/dispatch.page.js";
import { renderIncidents } from "/admin-web/src/pages/incidents.page.js";
import { renderSandbox } from "/admin-web/src/pages/sandbox.page.js";
import {
  mountSandboxMap,
  readSpawnInputsFromDOM,
  updateSandboxEntity,
  stopSimulationLoop,
} from "/admin-web/src/context/sandbox.context.js";
import { handleStudentAction } from "/mobile-app/src/services/student.service.js";
import { handleOperatorAction } from "/admin-web/src/services/operator.service.js";

const app = document.getElementById("app");
let countdownTimer;
let hubRefreshTimer;
let chargingRefreshTimer;
let expiryRefreshing = false;
let lowBatteryNotifiedTripId;

function activePage() {
  return state.role === "student" ? state.studentPage : state.operatorPage;
}

function navigation() {
  return state.role === "student" ? STUDENT_NAV : OPERATOR_NAV;
}

function pageTitle() {
  const firstName = escapeHtml(state.user?.displayName?.trim().split(/\s+/)[0] || "bạn");
  const titles = {
    home: [`Xin chào, ${firstName} 👋`, "Sẵn sàng cho hành trình hôm nay?"],
    hubs: ["Tìm một Hub phù hợp", "Chọn xe, chỗ đỗ hoặc trụ sạc quanh bạn."],
    trip: ["Hành trình của bạn", "Theo dõi chuyến đi và trạng thái đặt chỗ."],
    wallet: ["Điểm uy tín", "Tài khoản tốt giúp bạn luôn sẵn sàng di chuyển."],
    overview: ["Trung tâm điều hành", "Tổng quan mạng lưới Mobility Hub theo thời gian thực."],
    dispatch: ["Điều phối phương tiện", "Cân bằng nguồn xe giữa các Hub trong mạng lưới."],
    incidents: ["Quản lý sự cố", "Theo dõi cảnh báo xe và thiết bị cần hỗ trợ."],
    sandbox: ["What-if Sandbox", "Thử nghiệm kịch bản mà không ảnh hưởng dữ liệu thật."],
  };
  return titles[activePage()] || titles.home;
}

function navItem(item) {
  const incidentCount = item.id === "incidents" && state.role === "operator" ? activeIncidentCount(state) : 0;
  return `<button class="nav-item ${activePage() === item.id ? "active" : ""}" data-action="go" data-page="${item.id}" aria-label="${item.label}" aria-current="${activePage() === item.id ? "page" : "false"}">${icon(item.icon)}<span>${item.label}</span>${incidentCount ? `<em>${incidentCount}</em>` : ""}</button>`;
}

function renderPage() {
  const pages = {
    home: () => renderStudentHome(state),
    hubs: () => renderHubs(state),
    trip: () => renderTrip(state),
    wallet: () => renderWallet(state),
    overview: () => renderOperatorOverview(state),
    dispatch: () => renderDispatch(state),
    incidents: () => renderIncidents(state),
    sandbox: () => renderSandbox(state),
  };
  return (pages[activePage()] || pages.home)();
}

function mountVisibleMap() {
  const sandboxElement = document.querySelector("[data-sandbox-map]");
  if (sandboxElement) {
    mountSandboxMap(state.hubs).catch((error) => {
      console.error("Không thể tải bản đồ Sandbox:", error);
    });
    return;
  }
  const element = document.querySelector("[data-road-map]");
  if (!element) return;
  const userLocation = state.userLocation
    || state.locationRecommendation?.origin
    || (state.roadRoute?.origin && !state.roadRoute.origin.hubId ? state.roadRoute.origin : null);
  const visibleVehicles = state.role === "operator" ? (state.vehicles || []) : [];
  mountRoadMap(element, state.hubs, state.roadRoute, userLocation, visibleVehicles).catch((error) => {
    console.error("Không thể tải bản đồ:", error);
    showToast(error.message || "Không thể tải bản đồ. Hãy kiểm tra kết nối Internet rồi thử lại.", "error");
  });
}

function render() {
  if (!state.authReady) {
    document.body.dataset.themeRole = "auth";
    app.innerHTML = '<main class="auth-loading d-flex align-items-center justify-content-center min-vh-100" role="status"><div class="spinner-border text-success me-2" role="status"></div><span>Đang kiểm tra phiên đăng nhập...</span></main>';
    return;
  }
  if (!state.user) {
    document.body.dataset.themeRole = "auth";
    app.innerHTML = renderAuthScreen(state);
    return;
  }

  if (state.user) {
    state.role = state.user.role;
  }
  document.body.dataset.themeRole = state.role;
  const isOperatorView = state.role === "operator";
  const [title, subtitle] = pageTitle();
  const nav = navigation();
  app.innerHTML = `
    <aside class="sidebar ${isOperatorView ? "tailadmin-sidebar" : "bs-student-sidebar"}">
      <a class="brand" href="#" data-action="go" data-page="${state.role === "student" ? "home" : "overview"}" aria-label="Hubly trang chủ">
        <span class="brand-mark">${icon("bolt")}</span>
        <span class="brand-name">hubly<span>.</span><small>${isOperatorView ? "OPERATOR ADMIN" : "SMART MOBILITY"}</small></span>
      </a>
      <div class="nav-caption">${state.role === "student" ? "KHÔNG GIAN CỦA BẠN" : "MENU ĐIỀU HÀNH"}</div>
      <nav class="side-nav nav flex-column">${nav.map(navItem).join("")}</nav>
      <div class="sidebar-bottom">
        <div class="help-card"><span class="help-icon">${icon("leaf")}</span><b>${isOperatorView ? "Trung tâm điều hành" : "Đi xanh hơn mỗi ngày"}</b><p>${isOperatorView ? "Giám sát và điều phối phương tiện điện Khu đô thị ĐHQG-HCM." : "Mỗi chuyến đi góp phần tạo nên khu đô thị bền vững."}</p></div>
        <button class="reset-button" data-action="reset">${icon("close")} Làm mới dữ liệu</button>
        <span class="sidebar-version">HUBLY · SMART MOBILITY 2026</span>
      </div>
    </aside>
    <div class="main-column ${isOperatorView ? "tailadmin-main" : "bs-student-main"}">
      <header class="topbar ${isOperatorView ? "tailadmin-topbar" : "bs-student-topbar"}">
        <div class="mobile-brand"><span class="brand-mark">${icon("bolt")}</span><span class="brand-name">hubly<span>.</span></span></div>
        <div class="breadcrumb mb-0"><span>ĐHQG-HCM</span>${icon("arrow")}<strong>${state.role === "student" ? "Không gian sinh viên" : "Bảng điều hành trung tâm"}</strong></div>
        <div class="topbar-actions">
          <span class="live-pill"><i></i>${state.role === "student" ? "Hệ thống hoạt động" : "Trực tuyến"}</span>
          <div class="operator-user-pill d-none d-md-flex align-items-center gap-2">
            <div class="text-end lh-1">
              <div class="fw-semibold" style="font-size:12px">${escapeHtml(state.user.displayName || state.user.email)}</div>
              <small class="text-muted" style="font-size:10px">${isOperatorView ? "Người vận hành" : "Sinh viên"}</small>
            </div>
          </div>
          <button class="profile-button" data-action="logout" aria-label="Đăng xuất ${escapeHtml(state.user.email)}">Thoát</button>
        </div>
      </header>
      <main class="page-content ${isOperatorView ? "tailadmin-content" : "container-fluid"}">
        <div class="page-heading"><div><p class="eyebrow">${state.role === "student" ? "KHU ĐÔ THỊ ĐHQG-HCM" : "MẠNG LƯỚI ĐIỀU PHỐI · ĐHQG-HCM"}</p><h1>${title}</h1><p class="page-subtitle">${subtitle}</p></div>
          ${state.role === "operator" ? '<span class="updated-label"><span class="pulse-dot"></span> Cập nhật trực tiếp</span>' : ""}
        </div>
        ${renderPage()}
      </main>
      <nav class="bottom-nav" aria-label="Điều hướng chính">${nav.map(navItem).join("")}</nav>
    </div>
    ${state.role === "student" && state.pendingPersonalReserve ? renderPersonalReserveModal(state) : ""}`;
  startReservationCountdown();
  mountVisibleMap();
}

function renderPersonalReserveModal(state) {
  const pending = state.pendingPersonalReserve;
  if (!pending) return "";
  const hub = (state.hubs || []).find((h) => h.id === pending.hubId);
  const isCharging = pending.kind === "charging";
  const kindLabel = isCharging ? "Trụ sạc cho xe cá nhân" : "Ô đỗ cho xe cá nhân";
  const slotsLeft = isCharging ? (hub?.chargers ?? 0) : (hub?.parking ?? 0);
  const vehicles = state.ownedVehicles || [];
  const isVehicleUnavailable = (v) => {
    const waitingPickup = v.chargingSession?.status === "completed" && Boolean(v.chargingSession?.pickupDeadlineAt);
    if (["queued", "charging"].includes(v.status) || waitingPickup) return true;
    if (isCharging && Number(v.battery) >= 100) return true;
    return false;
  };
  const firstAvailable = vehicles.find((v) => !isVehicleUnavailable(v));
  const selectedId = (pending.ownedVehicleId && vehicles.some((v) => v.id === pending.ownedVehicleId && !isVehicleUnavailable(v)))
    ? pending.ownedVehicleId
    : (firstAvailable?.id || "");
  const hasSelectable = Boolean(firstAvailable);

  const vehicleListHtml = vehicles.length
    ? `<div class="reserve-vehicle-list" role="radiogroup" aria-label="Chọn phương tiện cá nhân">
        ${vehicles.map((v) => {
          const waitingPickup = v.chargingSession?.status === "completed" && Boolean(v.chargingSession?.pickupDeadlineAt);
          const isChargingNow = ["queued", "charging"].includes(v.status);
          const isFullBattery = isCharging && Number(v.battery) >= 100;
          const busy = isChargingNow || waitingPickup || isFullBattery;
          const checked = !busy && v.id === selectedId;
          const hasLoc = Number.isFinite(v.latitude) && Number.isFinite(v.longitude);
          const meta = isChargingNow
            ? `Đang ${v.status === "charging" ? "cắm sạc" : "xếp hàng sạc"}${v.chargingSession?.hubName ? ` tại ${escapeHtml(v.chargingSession.hubName)}` : ""} · Không thể đặt thêm chỗ`
            : waitingPickup
              ? "Vừa sạc đầy · Cần bấm 'Xác nhận đã lấy xe' tại mục Tài khoản trước"
              : isFullBattery
                ? "Pin đã đầy 100% · Không cần cắm sạc"
                : hasLoc
                  ? `Pin ${v.battery}% · ${v.hubName ? `Hub ${escapeHtml(v.hubName)}` : `GPS ${v.latitude.toFixed(4)}, ${v.longitude.toFixed(4)}`}`
                  : "Chưa nhận GPS từ thiết bị";
          return `
            <label class="reserve-vehicle-option ${checked ? "selected" : ""} ${busy ? "disabled" : ""}">
              <input type="radio" name="reserve-owned-vehicle" value="${escapeHtml(v.id)}" ${checked ? "checked" : ""} ${busy ? "disabled" : ""} />
              <div class="reserve-vehicle-meta">
                <b>${escapeHtml(v.name)}</b>
                <code class="reserve-device-code">${escapeHtml(v.deviceId)}</code>
                <small>${meta}</small>
              </div>
            </label>
          `;
        }).join("")}
      </div>`
    : `<div class="reserve-empty-box">
        <p class="mb-2">Bạn chưa đăng ký phương tiện cá nhân nào trong tài khoản.</p>
        <p class="mb-3 small text-muted">Chỉ phương tiện cá nhân đã khai báo tên xe và mã thiết bị (<code>HV-...</code>) mới được xác nhận giữ ô đỗ / trụ sạc tại Hub.</p>
        <button type="button" class="button button-primary btn btn-success w-100" data-action="go-register-owned">Đi tới trang Tài khoản đăng ký phương tiện ${icon("arrow")}</button>
      </div>`;

  return `
    <div class="reserve-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="reserve-modal-title">
      <div class="reserve-modal-card shadow-lg">
        <div class="reserve-modal-header">
          <div>
            <p class="eyebrow mb-1">XÁC NHẬN PHƯƠNG TIỆN CÁ NHÂN</p>
            <h2 id="reserve-modal-title">${kindLabel}</h2>
          </div>
          <button type="button" class="reserve-modal-close" data-action="close-reserve-modal" aria-label="Đóng">×</button>
        </div>
        <div class="reserve-modal-hub-box">
          <span>${icon("pin")} <b>${escapeHtml(hub?.name || pending.hubId)}</b></span>
          <small>${slotsLeft > 0 ? `Còn ${slotsLeft} ${isCharging ? "trụ sạc" : "ô đỗ"} trống` : `Hết ${isCharging ? "trụ sạc" : "ô đỗ"} · Sẽ vào hàng đợi tự động`}</small>
        </div>
        <p class="reserve-modal-lead">Chọn đúng phương tiện cá nhân bạn đang di chuyển để hệ thống ghi nhận <strong>tên xe</strong> và <strong>mã thiết bị</strong> vào lượt đặt tại Hub:</p>
        ${vehicleListHtml}
        ${vehicles.length ? `
          <div class="reserve-modal-actions">
            <button type="button" class="button button-outline" data-action="close-reserve-modal">Hủy</button>
            <button type="button" class="button button-primary btn btn-success" data-action="confirm-personal-reserve" ${hasSelectable ? "" : "disabled"}>Xác nhận đặt ${isCharging ? "trụ sạc" : "ô đỗ"} ${icon("arrow")}</button>
          </div>
        ` : `
          <div class="reserve-modal-actions">
            <button type="button" class="button button-outline w-100" data-action="close-reserve-modal">Đóng</button>
          </div>
        `}
      </div>
    </div>
  `;
}

function startReservationCountdown() {
  window.clearInterval(countdownTimer);
  if (!state.reservation) return;
  countdownTimer = window.setInterval(() => {
    const remaining = state.reservation ? state.reservation.expiresAt - Date.now() : 0;
    const value = document.querySelector(".countdown-value");
    if (value) value.textContent = formatCountdown(state.reservation.expiresAt);
    if (remaining <= 0 && !expiryRefreshing) {
      expiryRefreshing = true;
      refreshStudentData().then(() => {
        if (!state.reservation) showToast("Lượt giữ chỗ đã hết hạn, tài nguyên đã được giải phóng.");
      }).catch((error) => {
        showToast(error.message, "error");
      }).finally(() => {
        expiryRefreshing = false;
      });
    }
  }, 1000);
}

function setPage(page) {
  if (state.user) {
    state.role = state.user.role;
  }
  const valid = state.role === "student" ? STUDENT_NAV : OPERATOR_NAV;
  if (!valid.some((item) => item.id === page)) return;
  if (state.role === "student") state.studentPage = page;
  else state.operatorPage = page;
  saveState();
  render();
  if (state.user.role === "operator" && state.role === "operator") {
    refreshOperatorData().catch((error) => showToast(error.message, "error"));
  }
}

async function handleAction(button) {
  const { action, page, role } = button.dataset;
  if (action === "auth-mode") {
    state.authMode = button.dataset.mode === "register" ? "register" : "login";
    state.authError = "";
    render();
    return;
  }
  if (action === "logout") {
    try {
      await signOut();
      state.user = null;
      state.role = "student";
      state.authMode = "login";
      state.locationRecommendation = null;
      state.userLocation = null;
      state.locationStatus = "idle";
      state.locationShared = false;
      state.locationError = "";
      state.roadRoute = null;
      state.deviceEnrollment = null;
      state.pendingPersonalReserve = null;
      state.vehicles = [];
      state.dispatches = [];
      state.incidents = [];
      state.mapRouteStatus = "idle";
      state.mapRouteError = "";
      lowBatteryNotifiedTripId = undefined;
      window.clearInterval(hubRefreshTimer);
      window.clearInterval(chargingRefreshTimer);
      window.clearInterval(operatorRefreshTimer);
      window.clearInterval(countdownTimer);
      stopSimulationLoop();
      render();
    } catch (error) {
      showToast(error.message, "error");
    }
    return;
  }
  if (action === "locate") {
    state.locationStatus = "loading";
    state.locationError = "";
    state.locationRecommendation = null;
    render();
    try {
      state.locationRecommendation = await recommendNearbyHub(state.hubFilter === "all" ? "vehicle" : state.hubFilter);
      state.userLocation = state.locationRecommendation?.origin || null;
      if (state.locationRecommendation?.networkRoute && state.locationRecommendation?.nearestHub?.id) {
        state.roadRoute = state.locationRecommendation.networkRoute;
        state.routeDestinationHubId = state.locationRecommendation.nearestHub.id;
        state.mapRouteStatus = "success";
        state.mapRouteError = "";
      }
      state.locationStatus = "success";
      state.locationShared = true;
    } catch (error) {
      state.locationStatus = "error";
      state.locationError = error.message;
      if (error.origin) state.userLocation = error.origin;
      if (error.locationSaved) state.locationShared = true;
    }
    render();
    return;
  }
  if (action === "clear-location") {
    try {
      await clearSharedLocation();
      state.locationRecommendation = null;
      state.userLocation = null;
      state.locationStatus = "idle";
      state.locationShared = false;
      state.locationError = "";
      state.roadRoute = null;
      state.mapRouteStatus = "idle";
      state.mapRouteError = "";
      render();
      showToast("Đã xóa vị trí đã chia sẻ.");
    } catch (error) {
      showToast(error.message, "error");
    }
    return;
  }
  if (action === "route-from-device") {
    const destinationHubId = document.getElementById("student-route-destination")?.value;
    if (!destinationHubId) {
      showToast("Chọn Hub đích trước khi tìm đường.", "error");
      return;
    }
    state.routeDestinationHubId = destinationHubId;
    state.mapRouteStatus = "loading";
    state.mapRouteError = "";
    state.roadRoute = null;
    render();
    try {
      const origin = await getDevicePosition();
      state.userLocation = origin;
      await saveSharedLocation(origin);
      state.locationShared = true;
      state.roadRoute = await planRoadRoute({ origin, destinationHubId });
      state.mapRouteStatus = "success";
    } catch (error) {
      state.mapRouteStatus = "error";
      state.mapRouteError = error.message;
      if (error.locationSaved) state.locationShared = true;
    }
    render();
    return;
  }
  if (action === "view-charging-route") {
    const trip = state.trip;
    const recommendation = trip?.chargingRecommendation;
    if (!recommendation?.route) {
      showToast("Chưa có tuyến đường đến Hub sạc.", "error");
      return;
    }
    state.roadRoute = recommendation.route;
    state.routeDestinationHubId = recommendation.hub.id;
    state.mapRouteStatus = "success";
    state.mapRouteError = "";
    setPage("hubs");
    return;
  }
  if (action === "route-between-hubs") {
    const originHubId = document.getElementById("operator-route-origin")?.value;
    const destinationHubId = document.getElementById("operator-route-destination")?.value;
    if (!originHubId || !destinationHubId) {
      showToast("Chọn Hub điểm đi và điểm đến.", "error");
      return;
    }
    state.routeFromHubId = originHubId;
    state.routeToHubId = destinationHubId;
    state.mapRouteStatus = "loading";
    state.mapRouteError = "";
    state.roadRoute = null;
    render();
    try {
      state.roadRoute = await planRoadRoute({ originHubId, destinationHubId });
      state.mapRouteStatus = "success";
    } catch (error) {
      state.mapRouteStatus = "error";
      state.mapRouteError = error.message;
    }
    render();
    return;
  }
  if (action === "go") {
    setPage(page);
  } else if (action === "role") {
    // Role is strictly bound to account type: Admin stays operator, student stays student.
    return;
  } else if (action === "reset") {
    const tasks = [refreshHubs()];
    if (state.user.role === "student") tasks.push(refreshStudentData());
    if (state.user.role === "operator") tasks.push(refreshOperatorData());
    await Promise.all(tasks);
    showToast("Dữ liệu đã được tải lại từ máy chủ.");
  } else {
    const data = { ...button.dataset };
    const context = { render, setPage, refresh: refreshOperatorData };
    const handled = state.role === "student"
      ? await handleStudentAction(action, data, context)
      : await handleOperatorAction(action, data, context);
    if (!handled) console.warn("Không có trình xử lý cho thao tác:", action);
  }
}

app.addEventListener("click", (event) => {
  const button = event.target.closest("[data-action]");
  if (button) {
    if (button instanceof HTMLAnchorElement) event.preventDefault();
    handleAction(button).catch((error) => {
      console.error("Thao tác thất bại:", error);
      showToast(error.message || "Thao tác thất bại. Vui lòng thử lại.", "error");
    });
  }
});

app.addEventListener("submit", async (event) => {
  if (event.target.id === "owned-vehicle-form") {
    event.preventDefault();
    const values = new FormData(event.target);
    try {
      await handleStudentAction("register-owned-vehicle", {
        name: values.get("name"),
        hubId: values.get("hubId"),
      }, { render, setPage, refresh: refreshOperatorData });
    } catch (error) {
      showToast(error.message, "error");
    }
    return;
  }
  if (event.target.id === "wallet-topup-form") {
    event.preventDefault();
    const values = new FormData(event.target);
    state.walletAmount = Number(values.get("amountVnd"));
    state.walletSubmitting = true;
    render();
    try {
      await handleStudentAction("contribute", { amount: String(state.walletAmount) }, {
        render, setPage, refresh: refreshOperatorData,
      });
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      state.walletSubmitting = false;
      render();
    }
    return;
  }
  if (event.target.id !== "auth-form") return;
  event.preventDefault();
  const values = new FormData(event.target);
  const isRegister = state.authMode === "register";
  state.authSubmitting = true;
  state.authError = "";
  render();
  try {
    state.user = isRegister
      ? await signUp(values.get("displayName"), values.get("email"), values.get("password"))
      : await signIn(values.get("email"), values.get("password"));
    state.role = state.user.role;
    state.authReady = true;
    state.authSubmitting = false;
    state.locationRecommendation = null;
    state.locationStatus = "idle";
    state.locationShared = false;
    state.locationError = "";
    state.deviceEnrollment = null;
    if (state.user.role !== "operator") {
      state.vehicles = [];
      state.dispatches = [];
      state.incidents = [];
    }
    render();
    await refreshHubs();
    if (state.user.role === "student") await refreshStudentData();
    if (state.user.role === "operator") await refreshOperatorData();
    window.clearInterval(hubRefreshTimer);
    hubRefreshTimer = window.setInterval(() => refreshHubs(), 30_000);
    startChargingStatusPolling();
    startOperatorStatusPolling();
  } catch (error) {
    state.authSubmitting = false;
    state.authError = error.message;
    render();
  }
});

async function refreshHubs() {
  try {
    const freshHubs = await fetchHubs();
    const hubsChanged = JSON.stringify(freshHubs) !== JSON.stringify(state.hubs);
    state.hubs = freshHubs;
    const isTyping = ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName);
    if (hubsChanged && state.user && activePage() !== "sandbox" && !isTyping && !state.pendingPersonalReserve) {
      render();
    }
  } catch (error) {
    console.error("Không thể cập nhật Hub:", error);
    showToast("Không thể cập nhật dữ liệu Hub từ máy chủ.", "error");
  }
}

async function refreshStudentData() {
  if (!state.user) return;
  const [student, wallet] = await Promise.all([
    fetchStudentState(),
    fetchWalletTransactions(),
  ]);
  state.trust = student.trust;
  state.walletBalance = student.walletBalance;
  state.reservation = student.reservation;
  state.trip = student.trip;
  state.ownedVehicles = student.ownedVehicles || [];
  state.chargingSessions = student.chargingSessions || [];
  state.walletTransactions = wallet.transactions;
  render();
}

async function refreshChargingStatus() {
  if (!state.user || state.role !== "student") return;
  const previous = new Map((state.chargingSessions || []).map((session) => [session.id, session.status]));
  const previousReservationStatus = state.reservation?.status;
  const previousSnapshot = JSON.stringify({
    trust: state.trust,
    reservation: state.reservation,
    trip: state.trip,
    ownedVehicles: state.ownedVehicles || [],
    chargingSessions: state.chargingSessions || [],
  });

  const student = await fetchStudentState();

  state.trust = student.trust;
  state.walletBalance = student.walletBalance;
  state.reservation = student.reservation;
  state.trip = student.trip;
  state.ownedVehicles = student.ownedVehicles || [];
  state.chargingSessions = student.chargingSessions || [];

  const nextSnapshot = JSON.stringify({
    trust: state.trust,
    reservation: state.reservation,
    trip: state.trip,
    ownedVehicles: state.ownedVehicles,
    chargingSessions: state.chargingSessions,
  });

  const isTyping = ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName);
  if (previousSnapshot !== nextSnapshot && !isTyping && !state.pendingPersonalReserve) {
    render();
  }
  if (state.trip && state.trip.battery < 20 && lowBatteryNotifiedTripId !== state.trip.id) {
    lowBatteryNotifiedTripId = state.trip.id;
    const recommendation = state.trip.chargingRecommendation;
    const hubName = recommendation?.hub?.name;
    showToast(recommendation?.route
      ? `Pin yếu. Đã tìm tuyến đến Hub ${hubName}.`
      : hubName
        ? `Pin yếu. Hub ${hubName} còn trụ nhưng chưa tìm được tuyến.`
        : "Pin yếu. Hiện chưa tìm được Hub có trụ sạc trống.");
  } else if (!state.trip || state.trip.battery >= 20) {
    lowBatteryNotifiedTripId = undefined;
  }
  if (previousReservationStatus === "queued" && state.reservation?.status === "held") {
    showToast("Đến lượt bạn. Tài nguyên tại Hub đã được giữ chỗ.");
  }
  const completed = state.chargingSessions.find(
    (session) => session.status === "completed" && previous.get(session.id) !== "completed",
  );
  if (completed) {
    showToast(completed.ownedVehicleId
      ? `${completed.vehicleName || completed.vehicleId} đã sạc đạt ${completed.targetBattery}%! Vui lòng dời xe tại ${completed.hubName} trong vòng 60 phút.`
      : `${completed.vehicleName || completed.vehicleId} đã sạc đạt ${completed.targetBattery}% tại ${completed.hubName}!`);
  }
}

function startChargingStatusPolling() {
  window.clearInterval(chargingRefreshTimer);
  if (!state.user || state.role !== "student") return;
  chargingRefreshTimer = window.setInterval(() => {
    refreshChargingStatus().catch((error) => {
      console.error("Không thể cập nhật trạng thái sạc:", error);
    });
  }, 10_000);
}

async function refreshOperatorData(fullRender = true) {
  if (!state.user || state.user.role !== "operator") return;
  const previousLatest = state.dispatches?.[0];
  const previousDispatchSig = `${previousLatest?.id || ""}:${previousLatest?.status || ""}:${previousLatest?.quantity || 0}:${previousLatest?.sourceHubId || ""}:${previousLatest?.destinationHubId || ""}:${state.dispatches?.length || 0}`;
  const previousIncidentSig = (state.incidents || []).map((i) => `${i.id}:${i.status}`).join("|");
  const [incidentResult, dispatchResult, vehicleResult] = await Promise.all([
    fetch("/api/operator/incidents", { credentials: "same-origin", cache: "no-store" }).then(readApiResponse),
    fetch("/api/operator/dispatches", { credentials: "same-origin", cache: "no-store" }).then(readApiResponse),
    fetch("/api/operator/vehicles", { credentials: "same-origin", cache: "no-store" }).then(readApiResponse).catch(() => ({ vehicles: [] })),
  ]);
  state.incidents = incidentResult.incidents;
  state.dispatches = dispatchResult.dispatches;
  state.vehicles = vehicleResult.vehicles || [];
  const latest = state.dispatches[0];
  const nextDispatchSig = `${latest?.id || ""}:${latest?.status || ""}:${latest?.quantity || 0}:${latest?.sourceHubId || ""}:${latest?.destinationHubId || ""}:${state.dispatches?.length || 0}`;
  const nextIncidentSig = (state.incidents || []).map((i) => `${i.id}:${i.status}`).join("|");
  const dispatchChanged = previousDispatchSig !== nextDispatchSig;
  const incidentsChanged = previousIncidentSig !== nextIncidentSig;
  state.dispatchStatus = latest?.status === "approved" ? "Đang điều phối"
    : latest?.status === "completed" ? "Hoàn thành"
      : "Đề xuất mới";

  updateOperatorIncidentBadge(state);

  if ((dispatchChanged || incidentsChanged) && !fullRender) {
    await refreshHubs().catch(() => {});
  }

  if (activePage() === "overview") {
    updateRoadMapVehicles(state.vehicles);
    updateOperatorLiveTables(state);
    if (incidentsChanged) {
      const activityEl = document.getElementById("overview-activity-list");
      if (activityEl) {
        activityEl.innerHTML = state.incidents.length
          ? state.incidents.slice(0, 3).map(activityIncidentRow).join("")
          : '<div class="empty-inline">Chưa có sự cố mới.</div>';
      }
    }
    if (fullRender) render();
  } else if (activePage() === "dispatch") {
    if (fullRender || dispatchChanged) render();
  } else if (activePage() === "incidents") {
    if (fullRender || incidentsChanged) render();
  } else if (activePage() !== "sandbox") {
    if (fullRender) render();
  }
}

function updateOperatorIncidentBadge(state) {
  const count = activeIncidentCount(state);
  document.querySelectorAll('[data-action="go"][data-page="incidents"]').forEach((btn) => {
    const existing = btn.querySelector("em");
    if (count > 0) {
      if (existing) existing.textContent = String(count);
      else {
        const badge = document.createElement("em");
        badge.textContent = String(count);
        btn.appendChild(badge);
      }
    } else if (existing) {
      existing.remove();
    }
  });
  const metricEl = document.getElementById("overview-metric-incidents");
  if (metricEl) {
    metricEl.textContent = count.toString().padStart(2, "0");
  }
}

function updateOperatorLiveTables(state) {
  const uniqueVehicles = Array.from(
    new Map((state.vehicles || []).map((v) => [v.id, v])).values(),
  );
  state.vehicles = uniqueVehicles;

  const movingVehicles = uniqueVehicles.filter(
    (v) => v.status === "in_transit" || v.status === "in_use",
  );

  const movingHeadingH2 = document.getElementById("live-moving-heading")
    || document.querySelector(".live-moving-panel h2");
  if (movingHeadingH2) {
    movingHeadingH2.textContent = `Phương tiện đang di chuyển ngoài trạm (${movingVehicles.length} xe)`;
  }

  const movingBadge = document.getElementById("live-moving-badge");
  if (movingBadge) {
    movingBadge.innerHTML = movingVehicles.length > 0
      ? '<span class="live-pill" style="background: rgba(245, 158, 11, 0.15); color: #d97706;"><i style="background: #f59e0b;"></i> Đang di chuyển</span>'
      : '<span class="status-tag status-green"><i></i> Mạng lưới ổn định</span>';
  }

  const movingContainer = document.getElementById("live-moving-table-container");
  if (movingContainer) {
    if (movingVehicles.length > 0) {
      movingContainer.innerHTML = `
        <div class="table-card fleet-table-scroll" style="overflow-x: auto;">
          <div class="table-head" style="grid-template-columns: 95px 135px 1fr 85px 145px 190px; min-width: 780px;">
            <span>MÃ XE</span><span>TRẠNG THÁI</span><span>HÀNH TRÌNH / ĐÍCH ĐẾN</span><span>MỨC PIN</span><span>TỌA ĐỘ GPS</span><span>XỬ LÝ GIỮA ĐƯỜNG</span>
          </div>
          ${movingVehicles.map(movingVehicleRow).join("")}
        </div>
      `;
    } else {
      movingContainer.innerHTML = '<div style="padding: 16px; text-align: center; color: var(--text-muted, #64748b); font-size: 13px;">Hiện không có xe nào đang di chuyển ngoài đường. Toàn bộ xe công cộng đang đỗ tại các Hub.</div>';
    }
  }

  const fleetTotal = document.getElementById("fleet-count-total");
  if (fleetTotal) fleetTotal.textContent = `Danh mục toàn bộ phương tiện công cộng (${uniqueVehicles.length || 34} xe)`;
  const fleetReady = document.getElementById("fleet-count-ready");
  if (fleetReady) fleetReady.innerHTML = `<i></i> Sẵn sàng: ${uniqueVehicles.filter((v) => v.status === "ready").length}`;
  const fleetMoving = document.getElementById("fleet-count-moving");
  if (fleetMoving) fleetMoving.innerHTML = `<i></i> Di chuyển: ${movingVehicles.length}`;
  const fleetLow = document.getElementById("fleet-count-low");
  if (fleetLow) fleetLow.innerHTML = `<i></i> Pin &lt; 20%: ${uniqueVehicles.filter((v) => v.battery < 20).length}`;

  const fleetRows = document.getElementById("fleet-rows-container");
  if (fleetRows && uniqueVehicles.length > 0) {
    fleetRows.innerHTML = uniqueVehicles.map(operatorVehicleRow).join("");
  }
}

let operatorRefreshTimer;
function startOperatorStatusPolling() {
  window.clearInterval(operatorRefreshTimer);
  if (!state.user || state.role !== "operator") return;
  operatorRefreshTimer = window.setInterval(() => {
    if (state.user?.role === "operator" && ["overview", "dispatch", "incidents"].includes(activePage())) {
      const isTyping = ["INPUT", "SELECT", "TEXTAREA"].includes(document.activeElement?.tagName);
      if (!isTyping) refreshOperatorData(false).catch(() => {});
    }
  }, 2000);
}

async function readApiResponse(response) {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Yêu cầu thất bại (${response.status}).`);
  return payload;
}

app.addEventListener("dragstart", (event) => {
  const spawner = event.target.closest("#sim-draggable-spawner");
  if (!spawner) return;
  readSpawnInputsFromDOM();
  event.dataTransfer?.setData("text/plain", "hubly-sim-spawner");
});

app.addEventListener("input", (event) => {
  if (event.target.id === "sim-spawn-radius") {
    const label = document.getElementById("sim-spawn-radius-label");
    if (label) label.textContent = `${event.target.value}m`;
    readSpawnInputsFromDOM();
    return;
  }
  if (event.target.id === "sim-inspector-battery") {
    const valLabel = document.getElementById("sim-inspector-bat-val");
    if (valLabel) valLabel.textContent = `${event.target.value}%`;
    return;
  }
  if (event.target.id === "sim-inspector-trust") {
    const valLabel = document.getElementById("sim-inspector-trust-val");
    if (valLabel) valLabel.textContent = `${event.target.value}/100`;
    return;
  }
  if (event.target.id?.startsWith("sim-spawn-")) {
    readSpawnInputsFromDOM();
    return;
  }
  if (event.target.id !== "wallet-amount") return;
  state.walletAmount = Number(event.target.value);
  const amount = Number.isSafeInteger(state.walletAmount) && state.walletAmount > 0 ? state.walletAmount : 0;
  const points = Math.min(amount / 2000, Math.max(0, 100 - state.trust));
  const preview = document.getElementById("wallet-points-preview");
  if (preview) preview.textContent = `+${points.toFixed(2)} điểm`;
});

app.addEventListener("change", (event) => {
  if (event.target.name === "reserve-owned-vehicle" && state.pendingPersonalReserve) {
    state.pendingPersonalReserve = {
      ...state.pendingPersonalReserve,
      ownedVehicleId: event.target.value,
    };
    document.querySelectorAll(".reserve-vehicle-option").forEach((opt) => {
      const input = opt.querySelector('input[name="reserve-owned-vehicle"]');
      opt.classList.toggle("selected", Boolean(input?.checked));
    });
    return;
  }
  if (event.target.id === "sim-inspector-battery") {
    updateSandboxEntity(event.target.dataset.entityId, { battery: Number(event.target.value) });
    return;
  }
  if (event.target.id === "sim-inspector-trust") {
    updateSandboxEntity(event.target.dataset.entityId, { trustScore: Number(event.target.value) });
    return;
  }
  if (event.target.id === "sim-inspector-target") {
    updateSandboxEntity(event.target.dataset.entityId, { targetHubId: event.target.value });
    return;
  }
  if (event.target.id?.startsWith("sim-spawn-")) {
    readSpawnInputsFromDOM();
    return;
  }
  if (event.target.id === "dispatch-source") {
    state.dispatchSourceId = event.target.value;
    state.dispatchQuantity = undefined;
    if (state.dispatchDestinationId === state.dispatchSourceId) state.dispatchDestinationId = "";
    render();
  } else if (event.target.id === "dispatch-destination") {
    state.dispatchDestinationId = event.target.value;
    state.dispatchQuantity = undefined;
    render();
  } else if (event.target.id === "student-route-destination") {
    state.routeDestinationHubId = event.target.value;
    state.roadRoute = null;
    state.mapRouteStatus = "idle";
    state.mapRouteError = "";
    render();
  } else if (event.target.id === "operator-route-origin") {
    state.routeFromHubId = event.target.value;
    state.roadRoute = null;
    state.mapRouteStatus = "idle";
    state.mapRouteError = "";
    render();
  } else if (event.target.id === "operator-route-destination") {
    state.routeToHubId = event.target.value;
    state.roadRoute = null;
    state.mapRouteStatus = "idle";
    state.mapRouteError = "";
    render();
  }
});

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

async function initialize() {
  try {
    state.user = await restoreSession();
    if (state.user) state.role = state.user.role;
  } catch (error) {
    state.authError = error.message;
  }
  state.authReady = true;
  render();
  if (state.user) {
    try {
      const tasks = [refreshHubs()];
      if (state.user.role === "student") tasks.push(refreshStudentData());
      if (state.user.role === "operator") tasks.push(refreshOperatorData());
      await Promise.all(tasks);
    } catch (error) {
      showToast(error.message, "error");
    }
    hubRefreshTimer = window.setInterval(() => refreshHubs(), 30_000);
    startChargingStatusPolling();
    startOperatorStatusPolling();
  }
}

initialize();

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/service-worker.js").catch((error) => {
      console.error("Không thể đăng ký chế độ offline:", error);
    });
  });
}

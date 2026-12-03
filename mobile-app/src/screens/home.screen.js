import { icon } from "/shared/ui/icons.js";
import { hubCard } from "/shared/ui/hub-card.js";
import { formatCountdown, reservationDescription } from "/shared/ui/format.js";

export function renderStudentHome(state) {
  const reserved = state.reservation;
  const recommendation = state.locationRecommendation;
  const totalBikes = state.hubs.reduce((sum, h) => sum + (h.bikes || 0), 0);
  const totalChargers = state.hubs.reduce((sum, h) => sum + (h.chargers || 0), 0);
  return `<section class="welcome-grid">
      <div class="hero-card shadow-sm">
        <div class="hero-copy">
          <span class="hero-kicker">${icon("leaf")} DI CHUYỂN THÔNG MINH, SỐNG XANH HƠN</span>
          <h2>Đi đâu hôm nay?<br/><span>Hubly lo phần còn lại.</span></h2>
          <p>Tìm xe điện, chỗ đỗ và trạm sạc phù hợp quanh khu đô thị ĐHQG-HCM.</p>
          <button class="button button-lime btn fw-semibold" data-action="go" data-page="hubs">Khám phá các Hub ${icon("arrow")}</button>
        </div>
        <div class="hero-art" aria-hidden="true">
          <div class="orbit orbit-one"></div>
          <div class="orbit orbit-two"></div>
          <div class="art-sun"></div>
          <div class="art-hub">${icon("bolt")}</div>
          <span class="art-tag art-tag-top shadow-sm">${icon("bike")} <b>${totalBikes}</b><small>xe sẵn sàng</small></span>
          <span class="art-tag art-tag-bottom shadow-sm">${icon("plug")} <b>${totalChargers}</b><small>trụ sạc trống</small></span>
        </div>
      </div>
      <div class="trust-card shadow-sm">
        <span class="trust-label">ĐIỂM UY TÍN CỦA BẠN</span>
        <div class="trust-score">${state.trust}<small>/ 100</small></div>
        <div class="trust-meter progress"><i class="progress-bar bg-success" style="width:${Math.min(state.trust, 100)}%"></i></div>
        <p>${state.trust >= 80 ? "Tuyệt vời! Bạn luôn đủ điều kiện mượn xe và đặt chỗ." : "Duy trì điểm uy tín tốt để sử dụng đầy đủ các dịch vụ tại Hub."}</p>
        <button class="text-button" data-action="go" data-page="wallet">Xem tài khoản ${icon("arrow")}</button>
      </div>
    </section>
    ${reserved ? `<section class="reservation-banner shadow-sm">${icon("clock")}<div><b>${reserved.status === "queued" ? "Lượt đặt đang trong hàng đợi" : "Bạn đang có một lượt đặt chỗ"}</b><span>${escapeHtml(reservationDescription(reserved, state))} · ${reserved.status === "queued" ? `Vị trí chờ #${reserved.queuePosition || 1}` : `Còn hiệu lực ${formatCountdown(reserved.expiresAt)}`}</span></div><button class="text-button btn btn-sm btn-outline-success ms-auto px-3 py-1" data-action="go" data-page="trip">Xem chi tiết ${icon("arrow")}</button></section>` : ""}
    <section class="location-card shadow-sm">
      <div><p class="eyebrow">ĐỊNH VỊ &amp; GỢI Ý TRẠM</p><h2>Tìm Hub gần bạn</h2><p>Chỉ lấy vị trí khi bạn bấm nút. Hệ thống sẽ gợi ý Hub gần nhất còn phương tiện, chỗ đỗ hoặc trụ sạc trống.</p></div>
      <button class="button button-primary btn btn-success" data-action="locate" ${state.locationStatus === "loading" ? "disabled" : ""}>${state.locationStatus === "loading" ? "Đang tìm..." : "Dùng vị trí của tôi"}</button>
      ${state.locationStatus === "error" ? `<p class="location-message location-error mb-0" role="status">${escapeHtml(state.locationError || "Không lấy được vị trí.")}</p>` : ""}
      ${recommendation ? `<div class="location-result mb-0" role="status"><b>Gợi ý: ${escapeHtml(recommendation.nearestHub.name)}</b><span>${recommendation.nearestHub.distanceSource === "Dijkstra" ? `Quãng đường đường bộ ngắn nhất: ${recommendation.nearestHub.distanceKm.toFixed(2)} km.` : `Cách khoảng ${recommendation.nearestHub.distanceKm.toFixed(2)} km từ vị trí của bạn.`}</span><small>${escapeHtml(recommendation.note)}</small>${recommendation.networkRoute ? '<div class="mt-2"><button class="button button-outline btn btn-sm btn-outline-success" data-action="go" data-page="hubs">Xem lộ trình trên bản đồ</button></div>' : ""}</div>` : ""}
      ${state.locationShared ? '<button class="text-button location-clear" data-action="clear-location">Xóa vị trí đã chia sẻ</button>' : ""}
    </section>
    ${state.trip && state.trip.battery < 20 ? renderLowBatteryAlert(state.trip) : ""}
    <section class="section-block"><div class="section-heading"><div><p class="eyebrow">MẠNG LƯỚI QUANH BẠN</p><h2>Các Hub nổi bật</h2></div><button class="text-button" data-action="go" data-page="hubs">Xem tất cả ${icon("arrow")}</button></div>
      <div class="hub-grid">${state.hubs.slice(0, 3).map((hub) => hubCard(hub, state)).join("")}</div></section>
    <section class="section-block route-section"><div class="section-heading"><div><p class="eyebrow">HÀNH TRÌNH PHỔ BIẾN</p><h2>Gợi ý tuyến đường</h2></div><span class="route-pill">${icon("pin")} Khu đô thị ĐHQG-HCM</span></div>
      <div class="suggestion-card shadow-sm"><div class="suggestion-icon">${icon("route")}</div><div class="suggestion-copy"><b>Ga Metro ĐHQG <span>→</span> Khu Đại học Bách Khoa</b><p>Khoảng 1,1 km <i>·</i> Ước tính 8 phút di chuyển bằng xe điện</p></div><div class="suggestion-availability"><span>${state.hubs.find((h) => h.id === "metro")?.bikes ?? 0} xe</span><small>sẵn sàng tại điểm đi</small></div><button class="icon-button btn btn-outline-success p-0" data-action="go" data-page="hubs" aria-label="Xem các Hub">${icon("arrow")}</button></div>
    </section>`;
}

function renderLowBatteryAlert(trip) {
  const recommendation = trip.chargingRecommendation;
  const hub = recommendation?.hub;
  const route = recommendation?.route;
  let message = "Đang tìm Hub có trụ sạc còn trống.";
  if (trip.chargeRequested) {
    message = `Đã giữ lịch sạc ưu tiên và chuyển hướng đích đến về ${escapeHtml(trip.to)}${route ? ` · tuyến ${route.distanceKm.toFixed(2)} km` : ""}.`;
  } else if (hub && route) {
    message = `Hub gần nhất theo đường bộ: ${escapeHtml(hub.name)} · tuyến ${route.distanceKm.toFixed(2)} km · còn ${hub.freeChargers} trụ.`;
  } else if (hub) {
    message = `Hub gần nhất còn trụ: ${escapeHtml(hub.name)}, nhưng chưa tính được tuyến đường.`;
  } else if (recommendation?.reason === "no-available-chargers") {
    message = "Hiện không có Hub nào còn trụ sạc trống.";
  } else if (recommendation?.reason === "vehicle-location-unavailable") {
    message = "Chưa nhận được vị trí GPS mới nhất của xe.";
  }
  return `<section class="battery-alert shadow-sm">${icon("bolt")}<div><b>Cảnh báo pin yếu · còn ${trip.battery}%</b><span>${message}</span></div><div class="battery-alert-actions">${route ? '<button class="button button-outline btn btn-sm btn-outline-dark" data-action="view-charging-route">Chỉ đường</button>' : ""}<button class="button button-outline btn btn-sm btn-warning" data-action="request-charge" ${trip.chargeRequested ? "disabled" : ""}>${trip.chargeRequested ? "Đã giữ chỗ sạc" : "Đặt lịch sạc ngay"}</button></div></section>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

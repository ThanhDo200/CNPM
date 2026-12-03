import { icon } from "/shared/ui/icons.js";
import { formatCountdown, reservationDescription } from "/shared/ui/format.js";

export function renderTrip(state) {
  if (state.trip) {
    const isMaintenance = state.trip.vehicleStatus === "maintenance";
    const durationMin = state.trip.expectedDurationMinutes || 10;
    return `<section class="trip-active-card shadow-sm"><div class="trip-active-header"><span class="trip-state"><i></i> ${isMaintenance ? "HỖ TRỢ KHẨN CẤP · ĐƯA XE VỀ TRẠM" : "CHUYẾN ĐI ĐANG DIỄN RA"}</span><span class="trip-code">XE ${escapeHtml(state.trip.vehicleId || "đang cập nhật")}</span></div>
      <div class="trip-route-visual"><div class="route-point route-start"><i></i><div><small>ĐIỂM BẮT ĐẦU</small><b>${escapeHtml(state.trip.from)}</b></div></div><div class="route-connector"><i></i><i></i><i></i></div><div class="route-point route-end"><i></i><div><small>${isMaintenance ? "TRẠM TIẾP NHẬN SỬA CHỮA" : "ĐIỂM ĐẾN (ĐÃ GIỮ CHỖ ĐỖ)"}</small><b>${escapeHtml(state.trip.to)}</b><div style="margin-top:4px">${state.trip.assignedBay ? `<span class="badge bg-success text-white" style="font-size:0.75rem;padding:3px 8px;border-radius:4px">🎯 Ô đỗ chỉ định: <b>${escapeHtml(state.trip.assignedBay)}</b></span>` : '<span class="badge bg-light text-secondary border" style="font-size:0.75rem;padding:3px 8px;border-radius:4px">⏳ Đã giữ chỗ trước · Ô đỗ cụ thể được gán khi đến gần trạm</span>'}</div></div></div></div>
      <div class="trip-stats"><div><span>${icon("clock")} Thời gian dự kiến</span><b>${durationMin} phút</b></div><div><span>${icon("route")} Tình trạng xe</span><b>${isMaintenance ? "Cần bảo trì" : "Đang di chuyển"}</b></div><div><span>${icon("bolt")} Pin còn lại</span><b class="${state.trip.battery < 20 ? "text-danger" : ""}">${state.trip.battery}%</b></div></div>
      ${isMaintenance ? `<div class="battery-alert inline-alert">${icon("alert")}<div><b>Đã giữ chỗ khẩn cấp tại ${escapeHtml(state.trip.to)}</b><span>Kỹ thuật viên đã nhận thông báo. Vui lòng đưa xe vào vị trí đỗ tại trạm và bấm Kết thúc chuyến.</span></div></div>` : ""}
      ${state.trip.battery < 20 ? renderLowBatteryAlert(state.trip) : ""}
      ${state.trip.battery >= 20 && !isMaintenance ? `<div class="demo-hint">${icon("bolt")} <span>Mức pin hiện tại: ${state.trip.battery}%.</span><button class="text-button" data-action="simulate-battery">Kiểm tra cảnh báo pin yếu</button></div>` : ""}
      <div class="trip-buttons">
        <button class="button button-outline" data-action="report-midroute" ${isMaintenance ? "disabled" : ""}>${isMaintenance ? "Đang chờ thu hồi" : "Báo hỏng giữa đường (Chờ thu hồi)"}</button>
        <button class="button button-outline" data-action="report" ${isMaintenance ? "disabled" : ""}>${isMaintenance ? "Đã khóa ô khẩn cấp" : "Báo hỏng về Hub (Khóa ô)"}</button>
        <button class="button button-primary" data-action="end-trip">${isMaintenance ? "Đã đưa xe vào trạm" : (state.trip.assignedBay ? `Quét mã tại ${escapeHtml(state.trip.assignedBay)} & Kết thúc` : "Kết thúc chuyến")} ${icon("arrow")}</button>
      </div></section>
      <section class="section-block"><div class="section-heading"><div><p class="eyebrow">PHƯƠNG TIỆN</p><h2>Thông tin xe</h2></div></div><article class="vehicle-detail shadow-sm"><span class="vehicle-icon">${icon("bike")}</span><div><b>Xe đạp điện ${escapeHtml(state.trip.vehicleId)}</b><span>Xe dùng chung · Khởi hành từ ${escapeHtml(state.trip.from)} → Đích ${escapeHtml(state.trip.to)}</span></div><span class="battery-pill ${state.trip.battery < 20 ? "battery-low" : ""}">${icon("bolt")} ${state.trip.battery}%</span></article></section>`;
  }
  if (state.reservation) {
    const queued = state.reservation.status === "queued";
    const destinationOptions = state.hubs
      .filter((hub) => hub.id !== state.reservation.hubId)
      .map((hub) => `<option value="${escapeHtml(hub.id)}" ${hub.id === state.reservation.destinationHubId ? "selected" : ""}>${escapeHtml(hub.name)} (${hub.parking} ô đỗ trống)</option>`)
      .join("");
    const ownedBadge = state.reservation.ownedDeviceId
      ? `<div class="reserve-owned-pill"><span>Phương tiện cá nhân đã xác nhận</span><b>${escapeHtml(state.reservation.ownedVehicleName || "Xe cá nhân")}</b><code>${escapeHtml(state.reservation.ownedDeviceId)}</code></div>`
      : "";
    return `<section class="empty-state-card has-reservation shadow-sm"><span class="empty-icon">${icon(state.reservation.kind === "vehicle" ? "bike" : state.reservation.kind === "charging" ? "plug" : "parking")}</span><p class="eyebrow">${queued ? "ĐANG XẾP HÀNG TỰ ĐỘNG" : "ĐÃ GIỮ CHỖ CHO BẠN"}</p><h2>${escapeHtml(reservationDescription(state.reservation, state))}</h2><p>${queued ? `Vị trí hàng đợi: #${state.reservation.queuePosition || 1}. Hệ thống sẽ tự động cấp phát khi có chỗ trống.` : `Vui lòng đến Hub trong thời gian quy định để hoàn tất nhận chỗ. Mã đặt chỗ: ${escapeHtml(state.reservation.code)}.`}</p>${ownedBadge}<div class="countdown-box">${icon("clock")}<div><small>${queued ? "THỜI GIAN CHỜ TỐI ĐA" : "THỜI GIAN GIỮ CHỖ CÒN LẠI"}</small><b class="countdown-value">${formatCountdown(state.reservation.expiresAt)}</b></div></div>
      ${state.reservation.kind === "vehicle" && !queued ? `<div class="w-100 mb-3 text-start"><label for="trip-destination-hub" class="form-label small fw-semibold text-secondary mb-1">Chọn Hub trả xe (hệ thống tự động giữ trước 1 chỗ đỗ tại đích)</label><select id="trip-destination-hub" class="form-select form-select-sm">${destinationOptions}</select></div><button class="button button-primary button-wide" data-action="start-trip">Nhận xe &amp; Bắt đầu chuyến đi ${icon("arrow")}</button>` : ""}
      ${state.reservation.kind === "charging" && !queued ? `<button class="button button-primary button-wide" data-action="complete-reservation">Cắm sạc &amp; Bắt đầu sạc tại Hub ${icon("arrow")}</button>` : ""}
      ${state.reservation.kind === "parking" && !queued ? '<button class="button button-primary button-wide" data-action="complete-reservation">Hoàn tất sử dụng ô đỗ</button>' : ""}
      <button class="text-button cancel-link" data-action="cancel-reservation">Hủy lượt đặt</button></section>`;
  }

  return `<section class="empty-state-card shadow-sm"><span class="empty-icon">${icon("route")}</span><p class="eyebrow">CHƯA CÓ CHUYẾN ĐI</p><h2>Hành trình tiếp theo<br/>bắt đầu từ đây.</h2><p>Chọn một Hub gần bạn để đặt xe điện, chỗ đỗ hoặc trụ sạc.</p><button class="button button-primary" data-action="go" data-page="hubs">Tìm một Hub ${icon("arrow")}</button></section>`;
}

function renderLowBatteryAlert(trip) {
  const recommendation = trip.chargingRecommendation;
  const hub = recommendation?.hub;
  const route = recommendation?.route;
  let message = "Đang tìm Hub có trụ sạc còn trống.";
  if (trip.chargeRequested) {
    message = `Đã giữ lịch sạc ưu tiên và chuyển hướng đích đến về ${escapeHtml(trip.to)}${route ? ` · tuyến ${route.distanceKm.toFixed(2)} km` : ""}.`;
  } else if (hub && route) {
    message = `Hub gần nhất: ${escapeHtml(hub.name)} · tuyến ${route.distanceKm.toFixed(2)} km · còn ${hub.freeChargers} trụ.`;
  } else if (hub) {
    message = `Hub gần nhất còn trụ: ${escapeHtml(hub.name)}, nhưng chưa tính được tuyến đường.`;
  } else if (recommendation?.reason === "no-available-chargers") {
    message = "Hiện không có Hub nào còn trụ sạc trống.";
  } else if (recommendation?.reason === "vehicle-location-unavailable") {
    message = "Chưa nhận được vị trí GPS mới nhất của xe.";
  }
  return `<div class="battery-alert inline-alert">${icon("bolt")}<div><b>Pin yếu · còn ${trip.battery}%</b><span>${message}</span></div><div class="battery-alert-actions">${route ? '<button class="button button-outline" data-action="view-charging-route">Chỉ đường</button>' : ""}<button class="button button-outline" data-action="request-charge" ${trip.chargeRequested ? "disabled" : ""}>${trip.chargeRequested ? "Đã giữ chỗ sạc" : "Đặt lịch sạc ngay"}</button></div></div>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

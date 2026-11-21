import { icon } from "/shared/ui/icons.js";

export function renderWallet(state) {
  const amount = Number(state.walletAmount) || 1000;
  const points = Math.min(amount / 2000, Math.max(0, 100 - state.trust));
  const transactions = state.walletTransactions || [];
  const vehicles = state.ownedVehicles || [];
  const chargingSessions = state.chargingSessions || [];
  const enrollment = state.deviceEnrollment;
  return `${renderOwnedVehicles(vehicles, chargingSessions, enrollment)}
    <section class="wallet-grid mt-4"><div class="wallet-main-card shadow-sm"><div class="wallet-card-top"><span>${icon("wallet")} ĐIỂM UY TÍN TÀI KHOẢN</span><span class="wallet-chip">THÀNH VIÊN</span></div><p>Điểm uy tín hiện tại</p><div class="wallet-balance">${state.trust}<small>/ 100 điểm</small></div><div class="wallet-card-footer"><span>Mức tối thiểu sử dụng dịch vụ</span><b>&gt; 20 điểm</b></div></div>
      <div class="trust-info-card shadow-sm"><span class="trust-info-icon">${icon("leaf")}</span><h3>Điểm uy tín tốt,<br/>hành trình thuận lợi.</h3><p>Hoàn thành chuyến đi đúng hạn (+2 điểm). Vi phạm quá hạn nhận xe (-20 điểm), trả xe trễ hạn (-10 điểm) hoặc chiếm dụng trụ sạc quá 60 phút (-10 điểm).</p><div class="trust-meter progress"><i class="progress-bar bg-success" style="width:${Math.min(state.trust, 100)}%"></i></div><span class="trust-caption">${state.trust >= 80 ? "Hạng tốt · Đủ điều kiện sử dụng mọi dịch vụ" : "Điểm uy tín cần cải thiện"}</span></div></section>
    <section class="section-block contribution-section shadow-sm"><div class="section-heading"><div><p class="eyebrow">QUỸ BẢO TRÌ PHƯƠNG TIỆN</p><h2>Đóng góp phí bảo trì &amp; khôi phục điểm uy tín</h2></div><span class="route-pill">1.000đ = 0,5 điểm</span></div><p class="section-description">Đóng góp tự nguyện vào quỹ bảo trì hệ thống để khôi phục điểm uy tín sau vi phạm (tối đa 100 điểm).</p><form id="wallet-topup-form" class="wallet-topup-form"><label for="wallet-amount" class="form-label">Số tiền đóng góp (VND)</label><div class="wallet-amount-row"><input id="wallet-amount" class="form-control" name="amountVnd" type="number" min="1000" max="200000000" step="1" value="${escapeHtml(String(state.walletAmount ?? 10000))}" required ${state.walletSubmitting ? "disabled" : ""} /><button class="button button-primary btn btn-success" type="submit" ${state.trust >= 100 || state.walletSubmitting ? "disabled" : ""}>${state.trust >= 100 ? "Đã đạt tối đa 100 điểm" : state.walletSubmitting ? "Đang xử lý..." : "Xác nhận đóng góp"}</button></div><p class="wallet-preview">Điểm cộng tương ứng: <b id="wallet-points-preview">+${points.toFixed(2)} điểm</b></p></form><p class="wallet-note">${icon("alert")} Khoản đóng góp được ghi nhận vào quỹ bảo trì phương tiện kèm mã biên nhận giao dịch.</p></section>
    <section class="section-block contribution-section shadow-sm"><div class="section-heading"><div><p class="eyebrow">LỊCH SỬ GIAO DỊCH</p><h2>Giao dịch gần đây</h2></div></div>${transactions.length ? `<div class="wallet-transactions">${transactions.map((transaction) => `<article class="wallet-transaction"><div><b>${escapeHtml(transaction.reference)}</b><small>${new Intl.NumberFormat("vi-VN").format(transaction.amountVnd)}đ · ${new Date(transaction.createdAt).toLocaleString("vi-VN")}</small></div><strong>+${Number(transaction.trustPoints).toFixed(2)} điểm</strong></article>`).join("")}</div>` : '<p class="wallet-note">Chưa có giao dịch đóng góp nào.</p>'}</section>`;
}

function renderOwnedVehicles(vehicles, sessions, enrollment) {
  const sessionCards = sessions.slice(0, 5).map((session) => {
    const isWaitingPickup = Boolean(session.ownedVehicleId) && session.status === "completed" && Boolean(session.pickupDeadlineAt);
    const isPickedUp = session.status === "completed" && !isWaitingPickup;
    const label = isWaitingPickup ? "Đã sạc đầy (Chờ nhận xe)"
      : isPickedUp ? (session.ownedVehicleId ? "Đã nhận xe (Hoàn tất)" : "Đã sạc đầy (Hoàn tất)")
      : session.status === "charging" ? "Đang sạc"
      : session.status === "waiting_trip" ? "Chờ kết thúc chuyến"
      : session.status === "queued" ? "Đang xếp hàng" : "Đã hủy";
    const power = Number.isFinite(session.chargerPowerKw) ? ` · ${session.chargerPowerKw.toFixed(2)} kW · hiệu suất ${Math.round(session.chargerEfficiency * 100)}%` : "";
    const deadlineNote = isWaitingPickup ? " · Vui lòng dời xe sang ô thường trong 60 phút" : "";
    const actionButton = isWaitingPickup && session.ownedVehicleId
      ? `<button class="button button-primary btn btn-sm btn-success" data-action="pickup-owned-charge" data-owned-vehicle-id="${escapeHtml(session.ownedVehicleId)}">Xác nhận đã lấy xe</button>`
      : `<strong>${label}</strong>`;
    return `<article class="wallet-transaction"><div><b>${label} · ${escapeHtml(session.vehicleName || session.vehicleId)}</b><small>${escapeHtml(session.hubName)} · ${session.battery}% / ${session.targetBattery}%${power}${deadlineNote}</small></div>${actionButton}</article>`;
  }).join("");
  const vehicleCards = vehicles.length ? vehicles.map((vehicle) => {
    const isWaitingPickup = (vehicle.chargingSession?.status === "completed" || vehicle.status === "completed") && Boolean(vehicle.chargingSession?.pickupDeadlineAt);
    const active = ["queued", "charging"].includes(vehicle.status);
    const hasLocation = Number.isFinite(vehicle.latitude) && Number.isFinite(vehicle.longitude);
    const showBattery = hasLocation || active || isWaitingPickup;
    const status = isWaitingPickup ? "Đã sạc đầy (Chờ nhận xe)"
      : vehicle.status === "charging" ? "Đang sạc"
      : vehicle.status === "queued" ? "Đang chờ trụ"
      : !hasLocation ? "Chờ tín hiệu GPS"
      : vehicle.status === "low_battery" ? "Pin yếu" : "Sẵn sàng";
    const chargeProgress = vehicle.chargingSession?.status === "charging"
      ? ` · ${vehicle.chargingSession.battery}% / ${vehicle.chargingSession.targetBattery}%`
      : "";
    const batteryLabel = showBattery ? ` · ${vehicle.battery}%` : "";
    const location = (active || isWaitingPickup) && vehicle.chargingSession?.hubName
      ? `Đang tại ${escapeHtml(vehicle.chargingSession.hubName)}`
      : hasLocation
        ? `${vehicle.hubName ? `Hub ${escapeHtml(vehicle.hubName)} · ` : ""}GPS ${vehicle.latitude.toFixed(5)}, ${vehicle.longitude.toFixed(5)}`
        : vehicle.hubName ? `Hub ${escapeHtml(vehicle.hubName)}` : "Đang chờ thiết bị gửi GPS";
    const canRemove = vehicle.status !== "charging" && !isWaitingPickup;
    const primaryBtn = isWaitingPickup
      ? `<button type="button" class="button button-primary btn btn-sm btn-success" data-action="pickup-owned-charge" data-owned-vehicle-id="${escapeHtml(vehicle.id)}">Xác nhận đã lấy xe</button>`
      : active
        ? `<button type="button" class="button button-outline" disabled>${status}</button>`
        : `<button type="button" class="button button-soft" data-action="sync-owned-gps" data-owned-vehicle-id="${escapeHtml(vehicle.id)}">${hasLocation ? "📍 Cập nhật GPS" : "📍 Lấy GPS thiết bị"}</button>`;
    const removeBtn = `<button type="button" class="button button-outline button-danger-outline" data-action="remove-owned-vehicle" data-owned-vehicle-id="${escapeHtml(vehicle.id)}" data-vehicle-name="${escapeHtml(vehicle.name)}" ${canRemove ? "" : "disabled"} title="${canRemove ? "Gỡ phương tiện cá nhân khỏi tài khoản" : "Hoàn tất sạc và xác nhận lấy xe trước khi gỡ"}">Gỡ xe</button>`;
    return `<article class="wallet-transaction"><div><b>${escapeHtml(vehicle.name)}${batteryLabel}</b><small>${location} · Mã thiết bị ${escapeHtml(vehicle.deviceId)} · ${status}${chargeProgress}</small></div><div class="wallet-transaction-actions">${primaryBtn}${removeBtn}</div></article>`;
  }).join("") : '<p class="wallet-note">Bạn chưa đăng ký phương tiện cá nhân nào.</p>';
  const enrollmentCard = enrollment ? `<div class="wallet-note alert alert-info d-block"><b>Mã kết nối thiết bị (chỉ hiển thị một lần)</b><p class="mb-1">Sao chép thông tin cấu hình bên dưới vào thiết bị định vị trên xe của bạn, hoặc bấm nút bên dưới để gửi thử tín hiệu GPS &amp; pin IoT ngay.</p><pre class="mb-2 small" style="white-space:pre-wrap;word-break:break-all;overflow-x:auto">POST ${escapeHtml(`${window.location.origin}/api/iot/vehicles/${enrollment.deviceId}/telemetry`)}
Authorization: Bearer ${escapeHtml(enrollment.deviceToken)}
{"latitude":10.8814,"longitude":106.8016,"battery":35}</pre><button type="button" class="button button-primary btn btn-sm btn-success" data-action="test-owned-telemetry">⚡ Gửi tín hiệu IoT thử ngay (GPS + 35% pin)</button></div>` : "";
  return `<section class="section-block contribution-section shadow-sm mt-0"><div class="section-heading"><div><p class="eyebrow">PHƯƠNG TIỆN CÁ NHÂN &amp; THIẾT BỊ IoT</p><h2>Phương tiện của tôi</h2></div></div><form id="owned-vehicle-form" class="wallet-topup-form"><label for="owned-vehicle-name" class="form-label">Tên phương tiện cá nhân</label><div class="wallet-amount-row"><input id="owned-vehicle-name" class="form-control" name="name" type="text" minlength="2" maxlength="60" placeholder="Ví dụ: Xe máy điện cá nhân" required /><button class="button button-primary btn btn-success" type="submit">Đăng ký phương tiện</button></div></form><p class="wallet-note">Đăng ký phương tiện cá nhân và cập nhật tín hiệu GPS IoT tại đây. Khi cần gửi xe hoặc cắm sạc, hãy chọn <b>Ô đỗ</b> hoặc <b>Trụ sạc</b> tại trang <b>Tổng quan</b> hoặc <b>Các Hub</b>.</p>${enrollmentCard}<div class="wallet-transactions mt-2">${vehicleCards}</div>${sessionCards ? `<h3 class="h6 fw-bold mt-3 mb-2">Trạng thái phiên sạc</h3><div class="wallet-transactions">${sessionCards}</div>` : ""}</section>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

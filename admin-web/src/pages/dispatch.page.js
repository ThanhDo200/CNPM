import { icon } from "/shared/ui/icons.js";

export function renderDispatch(state) {
  const activeOrders = (state.dispatches || []).filter((item) => item.status !== "cancelled");
  const dispatch = state.dispatchDraft ? null : activeOrders[0];
  const sourceCandidates = state.hubs.filter((hub) => hub.bikes > 0);
  const defaultSource = sourceCandidates.slice().sort((left, right) => right.bikes - left.bikes)[0];
  const preferredSourceId = dispatch?.sourceHubId || state.dispatchSourceId || defaultSource?.id;
  const source = state.hubs.find((hub) => hub.id === preferredSourceId);
  const destinationCandidates = state.hubs.filter((hub) => hub.id !== source?.id);
  const preferredDestinationId = dispatch?.destinationHubId || state.dispatchDestinationId;
  const destination = destinationCandidates.find((hub) => hub.id === preferredDestinationId)
    || destinationCandidates.slice().sort((left, right) => left.bikes - right.bikes)[0];
  const proposed = dispatch?.status === "proposed";
  const approved = dispatch?.status === "approved";
  const completed = dispatch?.status === "completed";
  const sourceName = dispatch?.sourceName || source?.name || "Chưa có xe sẵn sàng";
  const destinationName = dispatch?.destinationName || destination?.name || "Chưa chọn Hub đích";
  const quantity = dispatch?.quantity || state.dispatchQuantity || 1;
  const canCreateDispatch = sourceCandidates.length > 0 && state.hubs.length > 1;
  const statusLabel = completed
    ? "Hoàn thành"
    : approved
      ? "Đang điều chuyển"
      : proposed
        ? "Đề xuất chờ duyệt"
        : "Lập lệnh mới";
  const history = state.dispatches || [];

  let actionButtons = "";
  if (!dispatch) {
    actionButtons = `<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="button button-outline" data-action="propose-dispatch" ${canCreateDispatch ? "" : "disabled"}>Lưu đề xuất</button><button class="button button-primary" data-action="approve-dispatch" ${canCreateDispatch ? "" : "disabled"}>Phê duyệt &amp; Điều phối ${icon("arrow")}</button></div>`;
  } else if (proposed) {
    actionButtons = `<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="button button-outline" data-action="new-dispatch">Chỉnh sửa</button><button class="button button-outline" data-action="reject-dispatch" data-id="${dispatch.id}">Từ chối đề xuất</button><button class="button button-primary" data-action="approve-dispatch" data-id="${dispatch.id}">Phê duyệt &amp; Giao thực hiện ${icon("arrow")}</button></div>`;
  } else if (approved) {
    actionButtons = `<div style="display:flex;gap:8px;align-items:center;"><span class="status-tag status-amber"><i class="pulse-dot"></i> Đang tự động di chuyển đến Hub đích theo tuyến đường...</span></div>`;
  } else if (completed) {
    actionButtons = `<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="button button-soft" disabled>Đã hoàn tất</button><button class="button button-outline" data-action="new-dispatch">Tạo lệnh mới</button></div>`;
  }

  return `<section class="dispatch-summary"><div class="dispatch-summary-icon">${icon("shuffle")}</div><div><p class="eyebrow">ĐIỀU PHỐI PHƯƠNG TIỆN</p><h2>${dispatch ? `Lệnh ${escapeHtml(dispatch.code)}` : "Tạo lệnh điều phối phương tiện"}</h2><p>${dispatch ? `${escapeHtml(sourceName)} → ${escapeHtml(destinationName)} · ${quantity} xe` : "Chọn Hub nguồn, Hub đích và số lượng xe. Khi phê duyệt, hệ thống tự động khóa xe tại Hub nguồn và giữ trước chỗ đỗ tại Hub đích."}</p></div><span class="status-tag ${completed ? "status-green" : approved ? "status-blue" : "status-amber"}"><i></i>${statusLabel}</span></section>
    <section class="panel-card transfer-card"><div class="panel-heading"><div><p class="eyebrow">${dispatch ? `LỆNH ${escapeHtml(dispatch.code)}` : "ĐỀ XUẤT ĐIỀU PHỐI"}</p><h2>Phân bổ lại phương tiện</h2></div><span class="route-pill">Mạng lưới Hub</span></div>${!dispatch ? `<div class="dispatch-selectors"><label for="dispatch-source">Hub nguồn<select id="dispatch-source">${sourceCandidates.map((hub) => `<option value="${escapeHtml(hub.id)}" data-available-vehicles="${hub.bikes}" ${hub.id === source?.id ? "selected" : ""}>${escapeHtml(hub.name)} · ${hub.bikes} xe sẵn sàng</option>`).join("")}</select></label><label for="dispatch-destination">Hub đích<select id="dispatch-destination">${destinationCandidates.map((hub) => `<option value="${escapeHtml(hub.id)}" data-free-parking="${hub.parking}" ${hub.id === destination?.id ? "selected" : ""}>${escapeHtml(hub.name)} · ${hub.parking} ô đỗ trống</option>`).join("")}</select></label></div>` : ""}<div class="transfer-route"><div class="transfer-location"><span class="location-icon source-location">${icon("pin")}</span><div><small>ĐIỂM ĐI · NGUỒN XE</small><h3>${escapeHtml(sourceName)}</h3><p>${source?.bikes ?? dispatch?.assignedCount ?? 0} xe sẵn sàng</p></div></div><div class="transfer-arrow">${icon("arrow")}<span>Giữ xe nguồn &amp; chỗ đích</span></div><div class="transfer-location"><span class="location-icon target-location">${icon("pin")}</span><div><small>ĐIỂM ĐẾN</small><h3>${escapeHtml(destinationName)}</h3><p>${destination?.parking ?? 0} ô đỗ trống · ${destination?.bikes ?? 0} xe</p></div></div></div><div class="transfer-quantity"><span>Số lượng xe điều chuyển</span><div>${!dispatch ? '<button class="quantity-button" data-action="quantity" data-delta="-1" aria-label="Giảm số xe">−</button>' : ""}<b id="quantity-value">${String(quantity).padStart(2, "0")} <small>xe</small></b>${!dispatch ? '<button class="quantity-button" data-action="quantity" data-delta="1" aria-label="Tăng số xe">+</button>' : ""}</div></div><div class="transfer-footer"><span>${icon("clock")} ${dispatch ? (completed ? "Lệnh điều phối đã hoàn tất thành công" : proposed ? "Đề xuất đang chờ xét duyệt" : `${dispatch.assignedCount} xe đang trong lộ trình điều chuyển`) : canCreateDispatch ? "Lệnh sẽ được kiểm tra và lưu trên hệ thống" : "Hiện không có xe sẵn sàng để điều phối"}</span>${actionButtons}</div></section>
    <section class="section-block"><div class="section-heading"><div><p class="eyebrow">THEO DÕI THỰC HIỆN</p><h2>Lịch sử điều phối gần đây</h2></div></div><div class="table-card"><div class="table-head"><span>MÃ LỆNH</span><span>LỘ TRÌNH</span><span>SỐ XE</span><span>TRẠNG THÁI</span></div>${history.map((item) => `<div class="table-row"><b>${escapeHtml(item.code)}</b><span>${escapeHtml(item.sourceName)} → ${escapeHtml(item.destinationName)}</span><span>${item.quantity} xe</span><span class="status-tag ${item.status === "completed" ? "status-green" : item.status === "approved" ? "status-blue" : item.status === "cancelled" ? "status-red" : "status-amber"}"><i></i>${item.status === "completed" ? "Hoàn thành" : item.status === "approved" ? "Đang di chuyển" : item.status === "cancelled" ? "Đã từ chối" : "Đề xuất"}</span></div>`).join("")}${!history.length ? '<div class="table-row"><span>Chưa có lệnh điều phối nào.</span></div>' : ""}</div></section>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

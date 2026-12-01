import { icon } from "/shared/ui/icons.js";
import {
  findBestDispatchPlan,
  hubCapacity,
  maxSafeDestIntake,
  suggestBalancedDispatch,
} from "/shared/ui/hub-card.js";

export function renderDispatch(state) {
  const activeOrders = (state.dispatches || []).filter((item) => item.status !== "cancelled");
  const dispatch = state.dispatchDraft ? null : activeOrders[0];
  const sourceCandidates = state.hubs.filter((hub) => (hub.dispatchBikes ?? hub.bikes) > 0);
  const autoPlan = findBestDispatchPlan(state.hubs, { allowPreventive: true });
  const defaultSource = (autoPlan && sourceCandidates.find((h) => h.id === autoPlan.source.id))
    || sourceCandidates.slice().sort((left, right) => hubCapacity(right) - hubCapacity(left))[0];
  const preferredSourceId = dispatch?.sourceHubId || state.dispatchSourceId || defaultSource?.id;
  const source = state.hubs.find((hub) => hub.id === preferredSourceId);
  const destinationCandidates = state.hubs.filter((hub) => hub.id !== source?.id);
  const preferredDestinationId = dispatch?.destinationHubId
    || state.dispatchDestinationId
    || (source?.id === autoPlan?.source?.id ? autoPlan?.dest?.id : undefined);
  const destination = destinationCandidates.find((hub) => hub.id === preferredDestinationId)
    || destinationCandidates
      .slice()
      .sort((left, right) => suggestBalancedDispatch(source, right, { allowPreventive: true }) - suggestBalancedDispatch(source, left, { allowPreventive: true }) || hubCapacity(left) - hubCapacity(right))[0];

  const sourceAvail = source?.dispatchBikes ?? source?.bikes ?? 0;
  const destSafeMax = Math.max(0, Math.min(destination?.parking ?? 0, maxSafeDestIntake(destination)));
  const maxTransferable = Math.max(1, Math.min(34, sourceAvail, destSafeMax || (destination?.parking ?? 1)));
  const suggestedQty = source && destination
    ? suggestBalancedDispatch(source, destination, { allowPreventive: true })
    : 0;
  const defaultQty = Math.min(maxTransferable, Math.max(1, suggestedQty || Math.min(2, maxTransferable)));
  const quantity = dispatch?.quantity || Math.min(maxTransferable, Math.max(1, state.dispatchQuantity || defaultQty));
  const canCreateDispatch = sourceCandidates.length > 0 && state.hubs.length > 1 && sourceAvail > 0 && (destination?.parking ?? 0) > 0;

  const sOccupied = source?.occupiedSlots ?? source?.totalBikes ?? source?.bikes ?? 0;
  const dOccupied = destination?.occupiedSlots ?? destination?.totalBikes ?? destination?.bikes ?? 0;
  const sTotal = (source?.totalSlots && source.totalSlots > 0) ? source.totalSlots : (sOccupied + (source?.parking ?? 0));
  const dTotal = (destination?.totalSlots && destination.totalSlots > 0) ? destination.totalSlots : (dOccupied + (destination?.parking ?? 0));
  const projSourcePct = !dispatch && source && sTotal > 0
    ? Math.min(100, Math.max(0, Math.round(((sOccupied - quantity) / sTotal) * 100)))
    : null;
  const projDestPct = !dispatch && destination && dTotal > 0
    ? Math.min(100, Math.max(0, Math.round(((dOccupied + quantity) / dTotal) * 100)))
    : null;

  const proposed = dispatch?.status === "proposed";
  const approved = dispatch?.status === "approved";
  const completed = dispatch?.status === "completed";
  const sourceName = dispatch?.sourceName || source?.name || "Chưa có xe sẵn sàng";
  const destinationName = dispatch?.destinationName || destination?.name || "Chưa chọn Hub đích";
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

  const destIncomingNote = (destination?.incomingBikes ?? 0) > 0 ? ` · +${destination.incomingBikes} đang đến` : "";
  const projectionNote = (!dispatch && projSourcePct !== null && projDestPct !== null)
    ? `Dự kiến sau điều phối (đã tính xe đang đến): Nguồn ${projSourcePct}% → Đích ${projDestPct}%`
    : "";

  return `<section class="dispatch-summary"><div class="dispatch-summary-icon">${icon("shuffle")}</div><div><p class="eyebrow">ĐIỀU PHỐI PHƯƠNG TIỆN</p><h2>${dispatch ? `Lệnh ${escapeHtml(dispatch.code)}` : "Tạo lệnh điều phối phương tiện"}</h2><p>${dispatch ? `${escapeHtml(sourceName)} → ${escapeHtml(destinationName)} · ${quantity} xe` : "Hệ thống tự động tính số lượng xe tối ưu (kể cả xe đang trên đường đến) để đưa Hub về vùng cân bằng Xanh ngay trong một lần điều phối."}</p></div><span class="status-tag ${completed ? "status-green" : approved ? "status-blue" : "status-amber"}"><i></i>${statusLabel}</span></section>
    <section class="panel-card transfer-card"><div class="panel-heading"><div><p class="eyebrow">${dispatch ? `LỆNH ${escapeHtml(dispatch.code)}` : "ĐỀ XUẤT ĐIỀU PHỐI"}</p><h2>Phân bổ lại phương tiện</h2></div><span class="route-pill">Mạng lưới Hub</span></div>${!dispatch ? `<div class="dispatch-selectors"><label for="dispatch-source">Hub nguồn<select id="dispatch-source">${sourceCandidates.map((hub) => `<option value="${escapeHtml(hub.id)}" data-available-vehicles="${hub.dispatchBikes ?? hub.bikes}" ${hub.id === source?.id ? "selected" : ""}>${escapeHtml(hub.name)} · ${hubCapacity(hub)}% (${hub.dispatchBikes ?? hub.bikes} xe khả dụng)</option>`).join("")}</select></label><label for="dispatch-destination">Hub đích<select id="dispatch-destination">${destinationCandidates.map((hub) => `<option value="${escapeHtml(hub.id)}" data-free-parking="${hub.parking}" data-max-green="${maxSafeDestIntake(hub)}" ${hub.id === destination?.id ? "selected" : ""}>${escapeHtml(hub.name)} · ${hubCapacity(hub)}% (${hub.parking} ô trống${hub.incomingBikes > 0 ? ` · +${hub.incomingBikes} đang đến` : ""})</option>`).join("")}</select></label></div>` : ""}<div class="transfer-route"><div class="transfer-location"><span class="location-icon source-location">${icon("pin")}</span><div><small>ĐIỂM ĐI · NGUỒN XE</small><h3>${escapeHtml(sourceName)}</h3><p>${sourceAvail || dispatch?.assignedCount || 0} xe khả dụng · Tải ${source ? `${hubCapacity(source)}%` : "—"}</p></div></div><div class="transfer-arrow">${icon("arrow")}<span>Giữ xe nguồn &amp; chỗ đích</span></div><div class="transfer-location"><span class="location-icon target-location">${icon("pin")}</span><div><small>ĐIỂM ĐẾN</small><h3>${escapeHtml(destinationName)}</h3><p>${destination?.parking ?? 0} ô đỗ trống · ${destination?.totalBikes ?? destination?.bikes ?? 0} xe${destIncomingNote} · Tải ${destination ? `${hubCapacity(destination)}%` : "—"}</p></div></div></div><div class="transfer-quantity"><span>Số lượng xe điều chuyển${projectionNote ? `<br/><small style="color:var(--text-muted,#64748b);font-weight:500;">${escapeHtml(projectionNote)}</small>` : ""}</span><div>${!dispatch ? '<button class="quantity-button" data-action="quantity" data-delta="-1" aria-label="Giảm số xe">−</button>' : ""}<b id="quantity-value">${String(quantity).padStart(2, "0")} <small>xe</small></b>${!dispatch ? '<button class="quantity-button" data-action="quantity" data-delta="1" aria-label="Tăng số xe">+</button>' : ""}</div></div><div class="transfer-footer"><span>${icon("clock")} ${dispatch ? (completed ? "Lệnh điều phối đã hoàn tất thành công" : proposed ? "Đề xuất đang chờ xét duyệt" : `${dispatch.assignedCount} xe đang trong lộ trình điều chuyển`) : canCreateDispatch ? "Lệnh sẽ khóa xe nguồn và giữ chỗ trước tại Hub đích" : "Hub nguồn hết xe khả dụng hoặc Hub đích hết ô đỗ trống"}</span>${actionButtons}</div></section>
    <section class="section-block"><div class="section-heading"><div><p class="eyebrow">THEO DÕI THỰC HIỆN</p><h2>Lịch sử điều phối gần đây</h2></div></div><div class="table-card"><div class="table-head"><span>MÃ LỆNH</span><span>LỘ TRÌNH</span><span>SỐ XE</span><span>TRẠNG THÁI</span></div>${history.map((item) => `<div class="table-row"><b>${escapeHtml(item.code)}</b><span>${escapeHtml(item.sourceName)} → ${escapeHtml(item.destinationName)}</span><span>${item.quantity} xe</span><span class="status-tag ${item.status === "completed" ? "status-green" : item.status === "approved" ? "status-blue" : item.status === "cancelled" ? "status-red" : "status-amber"}"><i></i>${item.status === "completed" ? "Hoàn thành" : item.status === "approved" ? "Đang di chuyển" : item.status === "cancelled" ? "Đã từ chối" : "Đề xuất"}</span></div>`).join("")}${!history.length ? '<div class="table-row"><span>Chưa có lệnh điều phối nào.</span></div>' : ""}</div></section>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

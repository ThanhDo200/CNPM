import { icon } from "/shared/ui/icons.js";
import { activeIncidentCount } from "/shared/ui/format.js";
import { hubCapacity, statusForHub } from "/shared/ui/hub-card.js";
import { renderOperatorRoadMap } from "/shared/ui/road-map.js";

export function renderOperatorOverview(state) {
  const totalBikes = state.hubs.reduce((sum, hub) => sum + (hub.totalBikes ?? hub.bikes), 0);
  const totalChargers = state.hubs.reduce((sum, hub) => sum + hub.chargers, 0);
  const alertCount = state.hubs.filter((hub) => hubCapacity(hub) > 80 || hubCapacity(hub) < 20).length;

  const overloaded = state.hubs.slice().sort((a, b) => hubCapacity(b) - hubCapacity(a))[0] || state.hubs[0];
  const underloaded = state.hubs.slice().sort((a, b) => hubCapacity(a) - hubCapacity(b))[0] || state.hubs[state.hubs.length - 1];
  const proposedOrder = (state.dispatches || []).find((d) => d.status === "proposed");
  const sourceHub = proposedOrder ? (state.hubs.find((h) => h.id === proposedOrder.sourceHubId) || overloaded) : overloaded;
  const destHub = proposedOrder ? (state.hubs.find((h) => h.id === proposedOrder.destinationHubId) || underloaded) : underloaded;
  const sourceName = sourceHub?.name || "Ga Metro ĐHQG";
  const destName = destHub?.name || "Khu dịch vụ trung tâm";
  const sourceBikes = sourceHub?.bikes ?? 0;
  const destBikes = destHub?.bikes ?? 0;
  const hasProposal = Boolean(proposedOrder || alertCount > 0);
  const transferQty = proposedOrder?.quantity || 6;

  return `<section class="metrics-grid"><article class="metric-card"><div class="metric-top"><span>TỔNG PHƯƠNG TIỆN</span><span class="metric-icon metric-green">${icon("bike")}</span></div><b>${totalBikes}</b><small><i class="trend-up">↑ 8%</i> trên toàn mạng lưới</small></article>
      <article class="metric-card"><div class="metric-top"><span>TRỤ SẠC SẴN SÀNG</span><span class="metric-icon metric-lime">${icon("plug")}</span></div><b>${totalChargers}</b><small>Trên ${state.hubs.length} Mobility Hub</small></article>
      <article class="metric-card"><div class="metric-top"><span>HUB CẦN CHÚ Ý</span><span class="metric-icon metric-amber">${icon("alert")}</span></div><b>${alertCount.toString().padStart(2, "0")}</b><small>${alertCount ? "Có Hub ngoài ngưỡng cân bằng" : "Mạng lưới đang cân bằng"}</small></article>
      <article class="metric-card"><div class="metric-top"><span>SỰ CỐ ĐANG MỞ</span><span class="metric-icon metric-rose">${icon("alert")}</span></div><b>${activeIncidentCount(state).toString().padStart(2, "0")}</b><small>Cần xác nhận xử lý</small></article></section>
    ${renderOperatorRoadMap(state)}
    <section class="operator-grid"><div class="panel-card network-panel"><div class="panel-heading"><div><p class="eyebrow">TÌNH TRẠNG MẠNG LƯỚI</p><h2>Trạng thái các Hub</h2></div><span class="live-pill"><i></i> Trực tiếp</span></div><div class="hub-operator-list">${state.hubs.map(operatorHubRow).join("")}</div><div class="threshold-legend"><span><i class="legend-red"></i> Dư xe (&gt; 80%)</span><span><i class="legend-amber"></i> Thiếu xe (&lt; 20%)</span><span><i class="legend-green"></i> Cân bằng (20%–80%)</span></div></div>
      <div class="panel-card activity-panel"><div class="panel-heading"><div><p class="eyebrow">HOẠT ĐỘNG MỚI</p><h2>Trung tâm sự kiện</h2></div><button class="text-button" data-action="go" data-page="incidents">Xem tất cả</button></div><div class="activity-list">${state.incidents.slice(0, 3).map((incident) => `<div class="activity-row"><span class="activity-marker ${incident.severity}">${icon("alert")}</span><div><b>${escapeHtml(incident.title)}</b><span>${escapeHtml(incident.location)}</span></div><small>${escapeHtml(incident.time)}</small></div>`).join("")}${!state.incidents.length ? '<div class="empty-inline">Chưa có sự cố mới.</div>' : ""}</div></div></section>
      <section class="panel-card dispatch-preview"><div class="panel-heading"><div><p class="eyebrow">ĐỀ XUẤT ĐIỀU PHỐI TỰ ĐỘNG</p><h2>Cân bằng nguồn xe giữa các Hub</h2></div><button class="button button-outline" data-action="go" data-page="dispatch">Mở điều phối ${icon("arrow")}</button></div>${hasProposal ? `<div class="preview-transfer"><span class="transfer-hub"><i class="hub-dot dot-green"></i><b>${escapeHtml(sourceName)}</b><small>${sourceBikes} xe · nguồn điều chuyển</small></span>${icon("shuffle", "transfer-icon")}<span class="transfer-hub"><i class="hub-dot dot-amber"></i><b>${escapeHtml(destName)}</b><small>${destBikes} xe · đích tiếp nhận</small></span><span class="transfer-amount">${transferQty} xe</span></div>` : '<div class="p-3 text-center text-muted small">Mạng lưới đang cân bằng an toàn (20%–80%), chưa cần điều phối phương tiện.</div>'}</section>`;
}

export function operatorHubRow(hub) {
  const percentage = hubCapacity(hub);
  const status = statusForHub(hub);
  return `<div class="operator-hub-row"><span class="hub-mini-icon ${hub.tone}">${icon("pin")}</span><div class="operator-hub-name"><b>${escapeHtml(hub.name)}</b><small>${hub.bikes} xe sẵn sàng · ${hub.parking} ô đỗ · ${hub.chargers} trụ sạc</small></div><div class="operator-capacity"><div class="capacity-meta"><span>Mức lấp đầy</span><b>${percentage}%</b></div><div class="progress-track"><i class="${status.className}" style="width:${Math.max(percentage, 4)}%"></i></div></div><span class="status-tag ${status.className}"><i></i>${status.text}</span></div>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

import { icon } from "/shared/ui/icons.js";
import { activeIncidentCount } from "/shared/ui/format.js";
import { hubCapacity, statusForHub, findBestDispatchPlan } from "/shared/ui/hub-card.js";
import { renderOperatorRoadMap } from "/shared/ui/road-map.js";

export function renderOperatorOverview(state) {
  const uniqueVehicles = Array.from(
    new Map((state.vehicles || []).map((v) => [v.id, v])).values(),
  );
  const totalBikes = uniqueVehicles.length
    || state.hubs.reduce((sum, hub) => sum + (hub.stationedBikes ?? hub.totalBikes ?? hub.bikes), 0);
  const totalChargers = state.hubs.reduce((sum, hub) => sum + hub.chargers, 0);
  const alertCount = state.hubs.filter((hub) => hubCapacity(hub) > 80 || hubCapacity(hub) < 20).length;

  const proposedOrder = (state.dispatches || []).find((d) => d.status === "proposed");
  const fallbackPlan = !proposedOrder ? findBestDispatchPlan(state.hubs) : null;
  const sourceHub = proposedOrder
    ? state.hubs.find((h) => h.id === proposedOrder.sourceHubId)
    : fallbackPlan?.source;
  const destHub = proposedOrder
    ? state.hubs.find((h) => h.id === proposedOrder.destinationHubId)
    : fallbackPlan?.dest;
  const sourceName = proposedOrder?.sourceName || sourceHub?.name || "Ga Metro ĐHQG";
  const destName = proposedOrder?.destinationName || destHub?.name || "Khu dịch vụ trung tâm";
  const sourceBikes = sourceHub?.dispatchBikes ?? sourceHub?.bikes ?? 0;
  const destBikes = destHub?.totalBikes ?? destHub?.bikes ?? 0;
  const transferQty = proposedOrder?.quantity ?? fallbackPlan?.quantity ?? 0;
  const hasProposal = Boolean(proposedOrder || (fallbackPlan && transferQty > 0));

  const movingVehicles = uniqueVehicles.filter(
    (v) => v.status === "in_transit" || v.status === "in_use",
  );

  return `<section class="metrics-grid">
      <article class="metric-card"><div class="metric-top"><span>TỔNG PHƯƠNG TIỆN</span><span class="metric-icon metric-green">${icon("bike")}</span></div><b>${totalBikes}</b><small><i class="trend-up">↑ 8%</i> trên toàn mạng lưới</small></article>
      <article class="metric-card"><div class="metric-top"><span>TRỤ SẠC SẴN SÀNG</span><span class="metric-icon metric-lime">${icon("plug")}</span></div><b>${totalChargers}</b><small>Trên ${state.hubs.length} Mobility Hub</small></article>
      <article class="metric-card"><div class="metric-top"><span>HUB CẦN CHÚ Ý</span><span class="metric-icon metric-amber">${icon("alert")}</span></div><b>${alertCount.toString().padStart(2, "0")}</b><small>${alertCount ? "Có Hub ngoài ngưỡng cân bằng" : "Mạng lưới đang cân bằng"}</small></article>
      <article class="metric-card"><div class="metric-top"><span>SỰ CỐ ĐANG MỞ</span><span class="metric-icon metric-rose">${icon("alert")}</span></div><b id="overview-metric-incidents">${activeIncidentCount(state).toString().padStart(2, "0")}</b><small>Cần xác nhận xử lý</small></article>
    </section>

    ${renderOperatorRoadMap(state)}

    <!-- DANH SÁCH XE ĐANG DI CHUYỂN NGOÀI MẠNG LƯỚI (TELEMETRY LIVE) -->
    <section class="panel-card live-moving-panel mb-4" style="border-left: 4px solid #f59e0b;">
      <div class="panel-heading">
        <div>
          <p class="eyebrow" style="color: #d97706;">GIÁM SÁT THỜI GIAN THỰC (IoT TELEMETRY)</p>
          <h2 id="live-moving-heading">Phương tiện đang di chuyển ngoài trạm (${movingVehicles.length} xe)</h2>
        </div>
        <div id="live-moving-badge">
          ${movingVehicles.length > 0
            ? '<span class="live-pill" style="background: rgba(245, 158, 11, 0.15); color: #d97706;"><i style="background: #f59e0b;"></i> Đang di chuyển</span>'
            : '<span class="status-tag status-green"><i></i> Mạng lưới ổn định</span>'}
        </div>
      </div>
      <div id="live-moving-table-container">
        ${movingVehicles.length > 0 ? `
          <div class="table-card fleet-table-scroll" style="overflow-x: auto;">
            <div class="table-head" style="grid-template-columns: 95px 135px 1fr 85px 145px 190px; min-width: 780px;">
              <span>MÃ XE</span>
              <span>TRẠNG THÁI</span>
              <span>HÀNH TRÌNH / ĐÍCH ĐẾN</span>
              <span>MỨC PIN</span>
              <span>TỌA ĐỘ GPS</span>
              <span>XỬ LÝ GIỮA ĐƯỜNG</span>
            </div>
            ${movingVehicles.map(movingVehicleRow).join("")}
          </div>
        ` : `
          <div style="padding: 16px; text-align: center; color: var(--text-muted, #64748b); font-size: 13px;">
            Hiện không có xe nào đang di chuyển ngoài đường. Toàn bộ xe công cộng đang đỗ tại các Hub.
          </div>
        `}
      </div>
    </section>

    <!-- TRẠNG THÁI CÁC HUB & SỰ CỐ -->
    <section class="operator-grid mb-4">
      <div class="panel-card network-panel">
        <div class="panel-heading">
          <div><p class="eyebrow">TÌNH TRẠNG MẠNG LƯỚI</p><h2>Trạng thái các Hub</h2></div>
          <span class="live-pill"><i></i> Trực tiếp</span>
        </div>
        <div class="hub-operator-list">${state.hubs.map(operatorHubRow).join("")}</div>
        <div class="threshold-legend">
          <span><i class="legend-red"></i> Dư xe (&gt; 80%)</span>
          <span><i class="legend-amber"></i> Thiếu xe (&lt; 20%)</span>
          <span><i class="legend-green"></i> Cân bằng (20%–80%)</span>
        </div>
      </div>

      <div class="panel-card activity-panel">
        <div class="panel-heading">
          <div><p class="eyebrow">HOẠT ĐỘNG MỚI</p><h2>Trung tâm sự kiện</h2></div>
          <button class="text-button" data-action="go" data-page="incidents">Xem tất cả</button>
        </div>
        <div class="activity-list" id="overview-activity-list">
          ${state.incidents.slice(0, 3).map(activityIncidentRow).join("")}
          ${!state.incidents.length ? '<div class="empty-inline">Chưa có sự cố mới.</div>' : ""}
        </div>
      </div>
    </section>

    <!-- ĐỀ XUẤT ĐIỀU PHỐI TỰ ĐỘNG -->
    <section class="panel-card dispatch-preview mb-4">
      <div class="panel-heading">
        <div><p class="eyebrow">ĐỀ XUẤT ĐIỀU PHỐI TỰ ĐỘNG</p><h2>Cân bằng nguồn xe giữa các Hub</h2></div>
        ${hasProposal && !proposedOrder
          ? `<button class="button button-outline" data-action="apply-sandbox-dispatch" data-source="${escapeHtml(sourceHub?.id || "")}" data-destination="${escapeHtml(destHub?.id || "")}" data-quantity="${transferQty}">Mở điều phối ${icon("arrow")}</button>`
          : `<button class="button button-outline" data-action="go" data-page="dispatch">Mở điều phối ${icon("arrow")}</button>`}
      </div>
      ${hasProposal ? `
        <div class="preview-transfer">
          <span class="transfer-hub"><i class="hub-dot dot-green"></i><b>${escapeHtml(sourceName)}</b><small>${sourceBikes} xe khả dụng · nguồn điều chuyển</small></span>
          ${icon("shuffle", "transfer-icon")}
          <span class="transfer-hub"><i class="hub-dot dot-amber"></i><b>${escapeHtml(destName)}</b><small>${destBikes} xe (gồm xe đang đến) · đích tiếp nhận</small></span>
          <span class="transfer-amount">${transferQty} xe</span>
        </div>
      ` : `<div class="p-3 text-center text-muted small">${alertCount ? "Có Hub chạm ngưỡng cảnh báo nhưng các Hub lân cận hiện chưa đủ ô trống an toàn (≤ 80%) để tiếp nhận thêm." : "Mạng lưới đang cân bằng an toàn (20%–80%), chưa cần điều phối phương tiện."}</div>`}
    </section>

    <!-- DANH MỤC TOÀN BỘ PHƯƠNG TIỆN CHUNG (34 XE) -->
    <section class="panel-card fleet-panel">
      <div class="panel-heading">
        <div>
          <p class="eyebrow">QUẢN LÝ ĐỘI XE</p>
          <h2 id="fleet-count-total">Danh mục toàn bộ phương tiện công cộng (${uniqueVehicles.length || 34} xe)</h2>
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <span class="status-tag status-green" id="fleet-count-ready"><i></i> Sẵn sàng: ${uniqueVehicles.filter((v) => v.status === "ready").length}</span>
          <span class="status-tag status-amber" id="fleet-count-moving"><i></i> Di chuyển: ${movingVehicles.length}</span>
          <span class="status-tag status-red" id="fleet-count-low"><i></i> Pin &lt; 20%: ${uniqueVehicles.filter((v) => v.battery < 20).length}</span>
        </div>
      </div>
      <div class="table-card fleet-table-scroll" style="max-height: 480px; overflow: auto;">
        <div class="table-head" style="grid-template-columns: 90px 180px 130px 110px 160px 100px; min-width: 770px; position: sticky; top: 0; background: var(--card-bg, #ffffff); z-index: 2;">
          <span>MÃ XE</span>
          <span>VỊ TRÍ / HUB</span>
          <span>TRẠNG THÁI</span>
          <span>MỨC PIN</span>
          <span>TỌA ĐỘ GPS</span>
          <span>CẬP NHẬT</span>
        </div>
        <div id="fleet-rows-container">
          ${uniqueVehicles.length > 0
            ? uniqueVehicles.map(operatorVehicleRow).join("")
            : '<div class="table-row"><span>Đang tải danh sách phương tiện...</span></div>'}
        </div>
      </div>
    </section>`;
}

export function activityIncidentRow(incident) {
  return `<div class="activity-row">
    <span class="activity-marker ${escapeHtml(incident.severity)}">${icon("alert")}</span>
    <div><b>${escapeHtml(incident.title)}</b><span>${escapeHtml(incident.location)}</span></div>
    <small>${escapeHtml(incident.time)}</small>
  </div>`;
}

export function operatorHubRow(hub) {
  const percentage = hubCapacity(hub);
  const status = statusForHub(hub);
  const incomingNote = hub.incomingBikes > 0 ? ` · 🚚 +${hub.incomingBikes} đang đến` : "";
  return `<div class="operator-hub-row"><span class="hub-mini-icon ${hub.tone}">${icon("pin")}</span><div class="operator-hub-name"><b>${escapeHtml(hub.name)}</b><small>${hub.bikes} xe sẵn sàng${incomingNote} · ${hub.parking} ô đỗ · ${hub.chargers} trụ sạc</small></div><div class="operator-capacity"><div class="capacity-meta"><span>Mức lấp đầy${hub.incomingBikes > 0 ? " (gồm xe đang đến)" : ""}</span><b>${percentage}%</b></div><div class="progress-track"><i class="${status.className}" style="width:${Math.max(percentage, 4)}%"></i></div></div><span class="status-tag ${status.className}"><i></i>${status.text}</span></div>`;
}

export function movingVehicleRow(v) {
  const destPrefix = v.chargingRequested ? "⚡ Sạc tại " : "Đến ";
  const dest = v.destinationHubName ? `${destPrefix}${v.destinationHubName}` : "Đang đến Hub đích";
  const batteryColor = v.battery > 50 ? "#10b981" : v.battery >= 20 ? "#f59e0b" : "#ef4444";
  return `<div class="table-row" style="grid-template-columns: 95px 135px 1fr 85px 145px 190px; min-width: 780px; font-size: 13px; background: rgba(245, 158, 11, 0.05);">
    <b style="color:#d97706;">🚴 ${escapeHtml(v.id)}</b>
    <span class="status-tag status-amber"><i></i>${v.status === "in_transit" ? "Đang điều chuyển" : "Đang chạy"}</span>
    <span><b>${escapeHtml(v.hubName || "Hub nguồn")}</b> &rarr; <b style="color:#2563eb;">${escapeHtml(dest)}</b></span>
    <b style="color:${batteryColor}">${v.battery}%</b>
    <small style="font-family:monospace;color:#475569;">${v.latitude.toFixed(5)}, ${v.longitude.toFixed(5)}</small>
    <div style="display:flex;gap:4px;flex-wrap:wrap;">
      <button type="button" class="button button-outline" style="padding:3px 8px;font-size:11px;" data-action="operator-divert-charge" data-id="${escapeHtml(v.id)}">⚡ Chuyển sạc</button>
      <button type="button" class="button button-outline" style="padding:3px 8px;font-size:11px;color:#dc2626;border-color:#fca5a5;" data-action="operator-vehicle-breakdown" data-id="${escapeHtml(v.id)}">🔧 Báo hỏng</button>
    </div>
  </div>`;
}

export function operatorVehicleRow(v) {
  let statusClass = "status-green";
  let statusText = "Sẵn sàng";
  if (v.status === "in_transit") {
    statusClass = "status-amber";
    statusText = "Đang điều chuyển";
  } else if (v.status === "in_use") {
    statusClass = "status-blue";
    statusText = "Đang sử dụng";
  } else if (v.status === "reserved") {
    statusClass = "status-blue";
    statusText = "Đã giữ chỗ";
  } else if (v.status === "low_battery") {
    statusClass = "status-red";
    statusText = "Pin yếu";
  } else if (v.status === "charging") {
    statusClass = "status-lime";
    statusText = "Đang sạc";
  } else if (v.status === "maintenance") {
    statusClass = "status-red";
    statusText = "Bảo trì";
  } else if (v.status === "offline") {
    statusClass = "status-red";
    statusText = "Mất kết nối";
  }

  const batteryColor = v.battery > 50 ? "#10b981" : v.battery >= 20 ? "#f59e0b" : "#ef4444";
  const locationText = v.status === "in_transit"
    ? `🚚 Đang đến ${v.destinationHubName || "Hub đích"}`
    : (v.hubName || "Tại trạm");

  return `<div class="table-row" style="grid-template-columns: 90px 180px 130px 110px 160px 100px; min-width: 770px; font-size: 13px;">
    <b>${escapeHtml(v.id)}</b>
    <span>${escapeHtml(locationText)}</span>
    <span class="status-tag ${statusClass}"><i></i>${statusText}</span>
    <div style="display:flex;align-items:center;gap:6px;">
      <div style="width:36px;height:6px;background:#e2e8f0;border-radius:3px;overflow:hidden;">
        <div style="width:${v.battery}%;height:100%;background:${batteryColor};border-radius:3px;"></div>
      </div>
      <b style="font-size:12px;color:${batteryColor}">${v.battery}%</b>
    </div>
    <small style="color:var(--text-muted, #64748b);font-family:monospace;">${v.latitude.toFixed(4)}, ${v.longitude.toFixed(4)}</small>
    <small style="color:var(--text-muted, #64748b);">${formatTimeAgo(v.updatedAt)}</small>
  </div>`;
}

function formatTimeAgo(timestamp) {
  if (!timestamp) return "—";
  const diffSec = Math.floor((Date.now() - timestamp) / 1000);
  if (diffSec < 5) return "Vừa xong";
  if (diffSec < 60) return `${diffSec}s trước`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m trước`;
  return `${Math.floor(diffMin / 60)}h trước`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);
}

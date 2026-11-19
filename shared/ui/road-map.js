function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function routeStatus(state) {
  if (state.mapRouteStatus === "loading") return "Đang tìm lộ trình ngắn nhất trên bản đồ…";
  if (state.mapRouteStatus === "error") return escapeHtml(state.mapRouteError || "Không tìm được tuyến đường.");
  if (state.roadRoute) {
    if (state.roadRoute.purpose === "low-battery") {
      return `Pin yếu · lộ trình đến ${escapeHtml(state.roadRoute.destination?.name || "Hub sạc")} · ${state.roadRoute.distanceKm.toFixed(2)} km`;
    }
    return `Lộ trình đề xuất · Quãng đường ${state.roadRoute.distanceKm.toFixed(2)} km`;
  }
  return "Chọn điểm đến rồi nhấn dẫn đường để xem lộ trình di chuyển trên bản đồ.";
}

function hubOptions(hubs, selectedId) {
  return hubs.map((hub) => (
    `<option value="${escapeHtml(hub.id)}" ${hub.id === selectedId ? "selected" : ""}>${escapeHtml(hub.name)}</option>`
  )).join("");
}

export function renderStudentRoadMap(state) {
  return `<section class="panel-card road-map-card shadow-sm">
    <div class="panel-heading"><div><p class="eyebrow">BẢN ĐỒ TRỰC TUYẾN</p><h2>Bản đồ và chỉ đường</h2></div><span class="route-pill">© OpenStreetMap</span></div>
    <div class="road-map-controls">
      <label for="student-route-destination">Điểm đến
        <select id="student-route-destination" class="form-select form-select-sm">${hubOptions(state.hubs, state.routeDestinationHubId)}</select>
      </label>
      <button class="button button-primary btn btn-success btn-sm" data-action="route-from-device" ${state.mapRouteStatus === "loading" ? "disabled" : ""}>${state.mapRouteStatus === "loading" ? "Đang tìm đường…" : "Dẫn đường từ vị trí của tôi"}</button>
    </div>
    <div class="road-map-canvas" id="student-road-map" data-road-map role="application" aria-label="Bản đồ khu vực ĐHQG-HCM"></div>
    <p class="road-map-status" role="status" aria-live="polite">${routeStatus(state)}</p>
    <p class="road-map-attribution">Lộ trình di chuyển ngắn nhất giữa các khu vực trong ĐHQG-HCM. Vị trí thiết bị chỉ được truy cập khi bạn yêu cầu.</p>
  </section>`;
}

export function renderOperatorRoadMap(state) {
  return `<section class="panel-card road-map-card operator-road-map">
    <div class="panel-heading"><div><p class="eyebrow">MẠNG LƯỚI HUB · ĐHQG-HCM</p><h2>Bản đồ giám sát và lộ trình điều chuyển</h2></div><span class="route-pill">© OpenStreetMap</span></div>
    <div class="road-map-controls">
      <label for="operator-route-origin">Điểm đi
        <select id="operator-route-origin">${hubOptions(state.hubs, state.routeFromHubId)}</select>
      </label>
      <label for="operator-route-destination">Điểm đến
        <select id="operator-route-destination">${hubOptions(state.hubs, state.routeToHubId)}</select>
      </label>
      <button class="button button-primary" data-action="route-between-hubs" ${state.mapRouteStatus === "loading" ? "disabled" : ""}>${state.mapRouteStatus === "loading" ? "Đang tìm tuyến…" : "Xem tuyến điều chuyển"}</button>
    </div>
    <div class="road-map-canvas" id="operator-road-map" data-road-map role="application" aria-label="Bản đồ Hub khu vực ĐHQG-HCM"></div>
    <p class="road-map-status" role="status" aria-live="polite">${routeStatus(state)}</p>
    <p class="road-map-attribution">Hiển thị vị trí các Mobility Hub và tuyến đường điều chuyển phương tiện trong Khu đô thị ĐHQG-HCM.</p>
  </section>`;
}

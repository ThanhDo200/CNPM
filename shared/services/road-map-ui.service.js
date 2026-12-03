let leafletPromise;
let activeMap;
let activeElement;
let activeMapId;
let lastMountedRouteKey = "";
let hasFittedInitialHubs = false;
let hubLayers;
let routeLayers;
let vehicleLayers;
let userLayers;
let activeTileLayer;
const activeVehicleMarkers = new Map();

const LEAFLET_CDN_JS = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js";

export function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;

  leafletPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = LEAFLET_CDN_JS;
    script.crossOrigin = "anonymous";
    script.onload = () => resolve(window.L);
    script.onerror = () => {
      leafletPromise = undefined;
      reject(new Error("Không tải được thư viện bản đồ Leaflet từ CDN."));
    };
    document.head.appendChild(script);
  });
  return leafletPromise;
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

function createLocationPinIcon(leaflet) {
  return leaflet.divIcon({
    className: "user-location-marker-wrapper",
    html: `
      <div class="user-location-pin" aria-label="Vị trí đang định vị">
        <span class="user-location-pulse"></span>
        <span class="user-location-head"><i></i></span>
      </div>
    `,
    iconSize: [36, 44],
    iconAnchor: [18, 38],
    popupAnchor: [0, -34],
  });
}

function createBikeMovingIcon(leaflet, vehicleId) {
  return leaflet.divIcon({
    className: "vehicle-moving-marker-wrapper",
    html: `
      <div style="position:relative;width:34px;height:34px;background:#f59e0b;border:2px solid #ffffff;border-radius:50%;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(0,0,0,0.35);cursor:pointer;" title="${escapeHtml(vehicleId)}">
        <span style="position:absolute;top:-4px;left:-4px;right:-4px;bottom:-4px;border:2px solid #f59e0b;border-radius:50%;animation:pulse-marker 1.5s infinite;pointer-events:none;"></span>
        <span style="font-size:16px;line-height:1;">🚴</span>
      </div>
    `,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    popupAnchor: [0, -18],
  });
}

function formatVehiclePopup(v) {
  const isTransit = v.status === "in_transit";
  return `
    <div style="min-width:180px;font-family:sans-serif;">
      <strong style="color:#d97706;font-size:14px;">🚴 ${escapeHtml(v.id)}</strong><br>
      <span style="display:inline-block;padding:2px 6px;border-radius:8px;font-size:10px;font-weight:bold;background:#fef3c7;color:#b45309;margin:3px 0;">
        ${isTransit ? "ĐANG ĐIỀU PHỐI (THEO TUYẾN ĐƯỜNG)" : "ĐANG SỬ DỤNG"}
      </span><br>
      <b>Xuất phát:</b> ${escapeHtml(v.hubName || "Hub")}<br>
      ${v.destinationHubName ? `<b>Đích đến:</b> ${escapeHtml(v.destinationHubName)}<br>` : ""}
      <b>Mức pin:</b> <strong>${v.battery}%</strong><br>
      <small style="color:#64748b;">GPS: ${Number(v.latitude).toFixed(5)}, ${Number(v.longitude).toFixed(5)}</small>
    </div>
  `;
}

export function updateRoadMapVehicles(vehicles) {
  if (!activeMap || !vehicleLayers) return;
  const leaflet = window.L;
  if (!leaflet) return;

  const movingVehicles = (Array.isArray(vehicles) ? vehicles : []).filter(
    (v) => (v.status === "in_transit" || v.status === "in_use")
      && Number.isFinite(Number(v.latitude))
      && Number.isFinite(Number(v.longitude)),
  );

  const currentIds = new Set(movingVehicles.map((v) => v.id));

  // Xóa các marker của xe đã đến nơi (không còn moving)
  for (const [id, marker] of activeVehicleMarkers.entries()) {
    if (!currentIds.has(id)) {
      vehicleLayers.removeLayer(marker);
      activeVehicleMarkers.delete(id);
    }
  }

  // Cập nhật vị trí mượt mà cho các xe đang di chuyển
  for (const v of movingVehicles) {
    const latLng = [Number(v.latitude), Number(v.longitude)];
    if (activeVehicleMarkers.has(v.id)) {
      const marker = activeVehicleMarkers.get(v.id);
      marker.setLatLng(latLng);
      marker.setPopupContent(formatVehiclePopup(v));
    } else {
      const marker = leaflet.marker(latLng, {
        icon: createBikeMovingIcon(leaflet, v.id),
        zIndexOffset: 800,
      });
      marker.bindPopup(formatVehiclePopup(v));
      marker.addTo(vehicleLayers);
      activeVehicleMarkers.set(v.id, marker);
    }
  }
}

export async function mountRoadMap(element, hubs, route, userLocation = null, vehicles = []) {
  const leaflet = window.L || await loadLeaflet();
  if (!element.isConnected) return;

  const currentMapId = element.id || element.dataset.roadMap || "road-map";

  if (activeMap && activeElement !== element) {
    let reattached = false;
    try {
      const container = activeMap.getContainer();
      if (activeMapId === currentMapId && container && element.parentNode) {
        // Tái sử dụng lại container Leaflet hiện có thay vì hủy đi tạo lại
        // Giữ nguyên 100% tọa độ góc nhìn (center), mức zoom và các tile đang tải
        element.replaceWith(container);
        activeElement = container;
        activeMap.invalidateSize({ animate: false });
        reattached = true;
      }
    } catch (err) {
      console.warn("Could not reattach map container, re-initializing map:", err);
    }
    if (!reattached) {
      try { activeMap.remove(); } catch {}
      activeMap = undefined;
      activeElement = undefined;
      activeMapId = undefined;
      lastMountedRouteKey = "";
      hasFittedInitialHubs = false;
      hubLayers = undefined;
      routeLayers = undefined;
      vehicleLayers = undefined;
      userLayers = undefined;
      activeTileLayer = undefined;
      activeVehicleMarkers.clear();
    }
  }

  const isFirstMount = !activeMap;

  if (!activeMap) {
    activeMap = leaflet.map(element, { scrollWheelZoom: false });
    // Thiết lập góc nhìn ban đầu ngay lập tức để Leaflet kích hoạt trạng thái loaded
    activeMap.setView([10.878, 106.800], 15);
    activeMap.on("dragstart", () => {
      hasFittedInitialHubs = true;
    });
    activeElement = element;
    activeMapId = currentMapId;
    activeTileLayer = leaflet.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
    }).addTo(activeMap);
    hubLayers = leaflet.featureGroup().addTo(activeMap);
    routeLayers = leaflet.featureGroup().addTo(activeMap);
    userLayers = leaflet.featureGroup().addTo(activeMap);
    vehicleLayers = leaflet.featureGroup().addTo(activeMap);
  }

  // 1. Cập nhật các Hub trạm cố định (chỉ vẽ lại khi có thay đổi)
  hubLayers.clearLayers();
  const validHubs = (Array.isArray(hubs) ? hubs : []).filter(
    (hub) => Number.isFinite(hub?.latitude) && Number.isFinite(hub?.longitude),
  );
  const hubMarkers = validHubs.map((hub) => {
    const marker = leaflet.circleMarker([hub.latitude, hub.longitude], {
      radius: 8,
      color: "#ffffff",
      weight: 3,
      fillColor: "#17684e",
      fillOpacity: 1,
    });
    marker.bindPopup(
      `<strong>${escapeHtml(hub.name)}</strong><br>${escapeHtml(hub.area)}<br>${hub.bikes ?? 0} xe · ${hub.chargers ?? 0} trụ sạc`,
    );
    marker.addTo(hubLayers);
    return marker;
  });

  // 2. Vị trí người dùng (User Location)
  userLayers.clearLayers();
  const locatedPoint = userLocation
    && Number.isFinite(Number(userLocation.latitude))
    && Number.isFinite(Number(userLocation.longitude))
    ? {
      latitude: Number(userLocation.latitude),
      longitude: Number(userLocation.longitude),
      name: userLocation.name || "Vị trí của bạn",
    }
    : (route?.origin
      && !route.origin.hubId
      && Number.isFinite(Number(route.origin.latitude))
      && Number.isFinite(Number(route.origin.longitude))
      ? {
        latitude: Number(route.origin.latitude),
        longitude: Number(route.origin.longitude),
        name: route.origin.name || "Vị trí của bạn",
      }
      : null);

  if (locatedPoint) {
    const userMarker = leaflet.marker([locatedPoint.latitude, locatedPoint.longitude], {
      icon: createLocationPinIcon(leaflet),
      zIndexOffset: 500,
    });
    userMarker.bindPopup(
      `<strong>${escapeHtml(locatedPoint.name)}</strong><br>Tọa độ: ${locatedPoint.latitude.toFixed(5)}, ${locatedPoint.longitude.toFixed(5)}`,
    );
    userMarker.addTo(userLayers);
  }

  // 3. Tuyến đường OpenStreetMap nối 2 trạm
  routeLayers.clearLayers();
  const routePoints = Array.isArray(route?.geometry)
    ? route.geometry
      .filter((point) => Number.isFinite(Number(point?.latitude)) && Number.isFinite(Number(point?.longitude)))
      .map((point) => [Number(point.latitude), Number(point.longitude)])
    : [];
  if (routePoints.length > 1) {
    leaflet.polyline(
      routePoints,
      { color: "#17684e", weight: 5, opacity: 0.88, lineCap: "round", lineJoin: "round" },
    ).addTo(routeLayers);
  }

  // 4. Cập nhật vị trí phương tiện đang di chuyển
  updateRoadMapVehicles(vehicles);

  activeMap.invalidateSize({ animate: false });

  const routeKey = routePoints.length > 1
    ? `${routePoints[0].join(",")}_${routePoints[routePoints.length - 1].join(",")}_${routePoints.length}`
    : "";
  const routeChanged = Boolean(routeKey && routeKey !== lastMountedRouteKey);
  lastMountedRouteKey = routeKey;

  // Chỉ fitBounds khi:
  // 1. Tuyến đường dẫn đường vừa được kích hoạt hoặc thay đổi (routeChanged)
  // 2. Hoặc lần đầu tiên hiển thị bản đồ có tọa độ Hub hợp lệ (!hasFittedInitialHubs)
  // Tuyệt đối không reset hay fitBounds khi cập nhật định kỳ hoặc khi người dùng đang zoom/kéo map
  try {
    if (routeChanged) {
      activeMap.fitBounds(leaflet.latLngBounds(routePoints), { padding: [28, 28] });
      hasFittedInitialHubs = true;
    } else if (isFirstMount || !hasFittedInitialHubs) {
      if (routePoints.length > 1) {
        activeMap.fitBounds(leaflet.latLngBounds(routePoints), { padding: [28, 28] });
        hasFittedInitialHubs = true;
      } else if (hubMarkers.length > 1) {
        const bounds = leaflet.featureGroup(hubMarkers).getBounds();
        if (bounds.isValid()) {
          activeMap.fitBounds(bounds, { padding: [28, 28], maxZoom: 16 });
          hasFittedInitialHubs = true;
        }
      } else if (hubMarkers.length === 1) {
        activeMap.setView(hubMarkers[0].getLatLng(), 16);
        hasFittedInitialHubs = true;
      }
    }
  } catch (boundsErr) {
    console.warn("FitBounds skipped:", boundsErr);
  }
}

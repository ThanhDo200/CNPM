let leafletPromise;
let activeMap;
let activeElement;
let activeLayers;
let activeTileLayer;

function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;

  leafletPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/shared/vendor/leaflet/leaflet.js";
    script.onload = () => resolve(window.L);
    script.onerror = () => {
      leafletPromise = undefined;
      reject(new Error("Không tải được thư viện bản đồ Leaflet."));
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

export async function mountRoadMap(element, hubs, route, userLocation = null) {
  const leaflet = window.L || await loadLeaflet();
  if (!element.isConnected) return;

  if (activeMap && activeElement !== element) {
    activeMap.remove();
    activeMap = undefined;
    activeLayers = undefined;
    activeTileLayer = undefined;
  }
  if (!activeMap) {
    activeMap = leaflet.map(element, { scrollWheelZoom: false });
    activeElement = element;
    activeLayers = leaflet.featureGroup().addTo(activeMap);
    activeTileLayer = leaflet.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',
    });
  }

  if (!activeMap.hasLayer(activeLayers)) activeLayers.addTo(activeMap);
  if (!activeMap.hasLayer(activeTileLayer)) activeTileLayer.addTo(activeMap);

  activeLayers.clearLayers();
  const validHubs = hubs.filter((hub) => Number.isFinite(hub.latitude) && Number.isFinite(hub.longitude));
  const markers = validHubs.map((hub) => {
    const marker = leaflet.circleMarker([hub.latitude, hub.longitude], {
      radius: 8,
      color: "#ffffff",
      weight: 3,
      fillColor: "#17684e",
      fillOpacity: 1,
    });
    marker.bindPopup(
      `<strong>${escapeHtml(hub.name)}</strong><br>${escapeHtml(hub.area)}<br>${hub.bikes} xe · ${hub.chargers} trụ sạc`,
    );
    marker.addTo(activeLayers);
    return marker;
  });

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

  let userMarker = null;
  if (locatedPoint) {
    userMarker = leaflet.marker([locatedPoint.latitude, locatedPoint.longitude], {
      icon: createLocationPinIcon(leaflet),
      zIndexOffset: 500,
    });
    userMarker.bindPopup(
      `<strong>${escapeHtml(locatedPoint.name)}</strong><br>Tọa độ: ${locatedPoint.latitude.toFixed(5)}, ${locatedPoint.longitude.toFixed(5)}`,
    );
    userMarker.addTo(activeLayers);
    markers.push(userMarker);
  }

  if (route?.geometry?.length > 1) {
    leaflet.polyline(
      route.geometry.map((point) => [point.latitude, point.longitude]),
      { color: "#17684e", weight: 5, opacity: 0.88, lineCap: "round", lineJoin: "round" },
    ).addTo(activeLayers);
  }

  activeMap.invalidateSize();
  const routePoints = route?.geometry?.map((point) => [point.latitude, point.longitude]) || [];
  if (routePoints.length > 1) {
    activeMap.fitBounds(leaflet.latLngBounds(routePoints), { padding: [28, 28] });
  } else if (userMarker && markers.length > 1) {
    activeMap.fitBounds(leaflet.featureGroup(markers).getBounds(), { padding: [32, 32], maxZoom: 16 });
    userMarker.openPopup();
  } else if (markers.length > 1) {
    activeMap.fitBounds(leaflet.featureGroup(markers).getBounds(), { padding: [28, 28], maxZoom: 16 });
  } else if (markers.length === 1) {
    activeMap.setView(markers[0].getLatLng(), 16);
  } else {
    activeMap.setView([10.878, 106.800], 15);
  }
}

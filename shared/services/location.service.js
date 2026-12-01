import { apiRequest } from "/shared/services/api.client.js";

export function getDevicePosition() {
  if (!navigator.geolocation) {
    return Promise.reject(new Error("Trình duyệt này không hỗ trợ định vị."));
  }

  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({
        latitude: coords.latitude,
        longitude: coords.longitude,
      }),
      (error) => {
        const messages = {
          1: "Bạn chưa cấp quyền vị trí. Hãy cho phép định vị rồi thử lại.",
          2: "Không lấy được vị trí từ thiết bị. Vui lòng thử lại.",
          3: "Lấy vị trí quá thời gian. Vui lòng thử lại.",
        };
        reject(new Error(messages[error.code] || "Không thể lấy vị trí thiết bị."));
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 0 },
    );
  });
}

export async function recommendNearbyHub(resource = "vehicle") {
  const location = await getDevicePosition();
  await saveSharedLocation(location);
  try {
    const result = await apiRequest("/routing/recommendation", {
      method: "POST",
      body: { ...location, resource },
    });
    return { ...result, origin: result.origin || location };
  } catch (error) {
    if (error instanceof Error) {
      error.locationSaved = true;
      error.origin = location;
    }
    throw error;
  }
}

export function saveSharedLocation(location) {
  return apiRequest("/users/me/location", { method: "PUT", body: location });
}

export function planRoadRoute(request) {
  return apiRequest("/routing/road-route", { method: "POST", body: request });
}

export function clearSharedLocation() {
  return apiRequest("/users/me/location", { method: "DELETE" });
}

export async function fetchHubs() {
  const result = await apiRequest("/hubs");
  return result.hubs.map((hub) => {
    const totalVehicles = hub.total_vehicles ?? hub.available_vehicles;
    return {
      id: hub.id,
      name: hub.name,
      area: hub.area,
      latitude: Number(hub.latitude),
      longitude: Number(hub.longitude),
      bikes: hub.available_vehicles,
      dispatchBikes: hub.dispatchable_vehicles ?? hub.available_vehicles,
      stationedBikes: hub.stationed_vehicles ?? totalVehicles,
      incomingBikes: hub.incoming_vehicles ?? 0,
      totalBikes: totalVehicles,
      totalSharedBikes: hub.total_shared_vehicles ?? totalVehicles,
      totalSlots: hub.total_parking_slots ?? (totalVehicles + hub.free_parking),
      parking: hub.free_parking,
      chargers: hub.free_chargers,
      demand: hub.available_vehicles < 4 ? "Cần bổ sung" : "Ổn định",
      tone: hub.available_vehicles < 4 ? "amber" : "mint",
    };
  });
}

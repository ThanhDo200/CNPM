export function formatCountdown(expiresAt) {
  const seconds = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function reservationDescription(reservation, state) {
  const hub = state.hubs.find((item) => item.id === reservation.hubId);
  const kind = reservation.kind === "vehicle" ? "Xe điện" : reservation.kind === "parking" ? "Ô đỗ" : "Trụ sạc";
  if (reservation.kind === "vehicle" && (reservation.destinationHubName || reservation.destinationHubId)) {
    const destHub = state.hubs.find((item) => item.id === reservation.destinationHubId);
    const destName = reservation.destinationHubName || destHub?.name || reservation.destinationHubId;
    return `${kind} tại ${hub ? hub.name : "Hub"} → Đích: ${destName}`;
  }
  if (reservation.ownedVehicleName || reservation.ownedDeviceId) {
    const label = reservation.ownedVehicleName
      ? `${reservation.ownedVehicleName}${reservation.ownedDeviceId ? ` (${reservation.ownedDeviceId})` : ""}`
      : reservation.ownedDeviceId;
    return `${kind} tại ${hub ? hub.name : "Hub"} · ${label}`;
  }
  return `${kind} tại ${hub ? hub.name : "Hub"}`;
}

export function activeIncidentCount(state) {
  return state.incidents.filter((incident) => incident.status !== "Đã xử lý").length;
}

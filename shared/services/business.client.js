import { apiRequest } from "/shared/services/api.client.js";

export async function fetchStudentState() {
  return apiRequest("/users/me/state");
}

export function registerOwnedVehicle(name) {
  return apiRequest("/users/me/vehicles", {
    method: "POST",
    body: { name },
  });
}

export function removeOwnedVehicle(id) {
  return apiRequest(`/users/me/vehicles/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function syncOwnedVehicleLocation(id, location) {
  return apiRequest(`/users/me/vehicles/${encodeURIComponent(id)}/location`, {
    method: "POST",
    body: location,
  });
}

export function requestOwnedVehicleCharging(id) {
  return apiRequest(`/users/me/vehicles/${encodeURIComponent(id)}/charging`, {
    method: "POST",
  });
}

export function pickupOwnedVehicle(id) {
  return apiRequest(`/users/me/vehicles/${encodeURIComponent(id)}/pickup`, {
    method: "POST",
  });
}

export async function reserveResource(hubId, kind, destinationHubId, ownedVehicleId) {
  const body = { hubId, kind };
  if (destinationHubId) body.destinationHubId = destinationHubId;
  if (ownedVehicleId) body.ownedVehicleId = ownedVehicleId;
  return apiRequest("/reservations", { method: "POST", body });
}

export function cancelReservation(id) {
  return apiRequest(`/reservations/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function completeReservation(id) {
  return apiRequest(`/reservations/${encodeURIComponent(id)}/complete`, { method: "POST" });
}

export function startTrip(reservationId, destinationHubId) {
  const body = destinationHubId ? { reservationId, destinationHubId } : { reservationId };
  return apiRequest("/trips", { method: "POST", body });
}

export function finishTrip(id) {
  return apiRequest(`/trips/${encodeURIComponent(id)}/complete`, { method: "POST" });
}

export function simulateLowBattery(id) {
  return apiRequest(`/trips/${encodeURIComponent(id)}/demo-low-battery`, { method: "POST" });
}

export function requestCharging(id) {
  return apiRequest(`/trips/${encodeURIComponent(id)}/charging-request`, { method: "POST" });
}

export function createDemoTopUp(amountVnd) {
  return apiRequest("/wallet/demo-top-ups", { method: "POST", body: { amountVnd } });
}

export function fetchWalletTransactions() {
  return apiRequest("/wallet/transactions");
}

export function submitIncident(description = "", breakdownType = "midroute", vehicleId) {
  const body = { description, breakdownType };
  if (vehicleId) body.vehicleId = vehicleId;
  return apiRequest("/incidents", { method: "POST", body });
}

export function reportOperatorVehicleBreakdown(vehicleId, breakdownType = "midroute", description = "") {
  return apiRequest(`/operator/vehicles/${encodeURIComponent(vehicleId)}/breakdown`, {
    method: "POST",
    body: { breakdownType, description },
  });
}

export function divertOperatorVehicleCharging(vehicleId, targetHubId) {
  return apiRequest(`/operator/vehicles/${encodeURIComponent(vehicleId)}/divert-charging`, {
    method: "POST",
    body: targetHubId ? { targetHubId } : {},
  });
}

export function fetchOperatorIncidents() {
  return apiRequest("/operator/incidents");
}

export function updateOperatorIncident(id, status) {
  return apiRequest(`/operator/incidents/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { status },
  });
}

export function fetchOperatorDispatches() {
  return apiRequest("/operator/dispatches");
}

export function createOperatorDispatch(sourceHubId, destinationHubId, quantity, autoApprove = true) {
  return apiRequest("/operator/dispatches", {
    method: "POST",
    body: { sourceHubId, destinationHubId, quantity, autoApprove },
  });
}

export function approveOperatorDispatch(id) {
  return apiRequest(`/operator/dispatches/${encodeURIComponent(id)}/approve`, { method: "POST" });
}

export function rejectOperatorDispatch(id, reason) {
  return apiRequest(`/operator/dispatches/${encodeURIComponent(id)}/reject`, {
    method: "POST",
    body: reason ? { reason } : {},
  });
}

export function completeOperatorDispatch(id) {
  return apiRequest(`/operator/dispatches/${encodeURIComponent(id)}/complete`, { method: "POST" });
}

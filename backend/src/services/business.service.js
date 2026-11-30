import { randomInt } from "node:crypto";
import { pool } from "../db/pool.js";
import { haversineKm, nearestHubs, shortestRoadPath } from "./routing.service.js";
import { publishMqtt } from "../iot/mqtt.transport.js";
import {
  activateTripCharging,
  listOwnedVehicles,
  listStudentChargingSessions,
  scheduleChargingQueues,
} from "./charging.service.js";

const AVERAGE_SPEED_KMH = 5;
const MIN_HOLD_MINUTES = 10;
const MAX_HOLD_MINUTES = 60;
const RESERVATION_EXPIRY_PENALTY = 20;
const LATE_TRIP_PENALTY = 10;

export function estimateHoldMinutes(distanceKm) {
  if (distanceKm === null) return MIN_HOLD_MINUTES;
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    throw new RangeError("Route distance must be a non-negative number.");
  }
  const estimatedMinutes = Math.ceil((distanceKm / AVERAGE_SPEED_KMH) * 60);
  return Math.min(MAX_HOLD_MINUTES, Math.max(MIN_HOLD_MINUTES, estimatedMinutes));
}

export function calculateHubUtilization({ totalVehicles = 0, freeParking = 0, freeChargers = 0 }) {
  const vehicles = Math.max(0, Number(totalVehicles) || 0);
  const parking = Math.max(0, Number(freeParking) || 0);
  const chargers = Math.max(0, Number(freeChargers) || 0);
  const totalSlots = vehicles + parking + chargers;
  if (totalSlots <= 0) return 0;
  return Math.round((vehicles / totalSlots) * 100);
}

export function calculateBalancedDispatch(sourceHub, destinationHub, options = {}) {
  const allowPreventive = Boolean(options.allowPreventive);
  const sourceVehicles = Math.max(0, Number(sourceHub.totalVehicles) || 0);
  const sourceParking = Math.max(0, Number(sourceHub.freeParking) || 0);
  const sourceChargers = Math.max(0, Number(sourceHub.freeChargers) || 0);
  const sourceUnheldPersonal = Math.max(0, Number(sourceHub.unheldIncomingPersonal) || 0);
  const sourceTotalSlots = sourceVehicles + sourceParking + sourceChargers;

  const destVehicles = Math.max(0, Number(destinationHub.totalVehicles) || 0);
  const destParking = Math.max(0, Number(destinationHub.freeParking) || 0);
  const destChargers = Math.max(0, Number(destinationHub.freeChargers) || 0);
  const destUnheldPersonal = Math.max(0, Number(destinationHub.unheldIncomingPersonal) || 0);
  const destTotalSlots = destVehicles + destParking + destChargers;

  if (sourceTotalSlots <= 0 || destTotalSlots <= 0) return 0;

  const postSourceSlots = (q) => (
    (sourceVehicles - q)
    + Math.max(0, sourceParking + q - sourceUnheldPersonal)
    + sourceChargers
  );
  const postSourcePct = (q) => {
    const slots = postSourceSlots(q);
    return slots > 0 ? Math.round(((sourceVehicles - q) / slots) * 100) : 0;
  };

  const effectiveDestParking = Math.max(0, destParking - destUnheldPersonal);
  const effectiveDestSlots = destVehicles + effectiveDestParking + destChargers;
  if (effectiveDestSlots <= 0) return 0;
  const postDestPct = (q) => Math.round(((destVehicles + q) / effectiveDestSlots) * 100);

  const sourcePct = postSourcePct(0);
  const destPct = postDestPct(0);
  const sourceIsRed = sourcePct > 80;
  const destIsAmber = destPct < 20;

  if (!sourceIsRed && !destIsAmber && !allowPreventive) return 0;
  if (!sourceIsRed && !destIsAmber && (sourcePct - destPct) < 20) return 0;

  const availableAtSource = Math.max(
    0,
    Number(sourceHub.dispatchableVehicles ?? sourceHub.availableVehicles ?? Math.max(0, sourceVehicles - 1)) || 0,
  );
  const physicalMax = Math.min(34, availableAtSource, effectiveDestParking);
  if (physicalMax < 1) return 0;

  let minToExitRed = 0;
  if (sourceIsRed) {
    minToExitRed = sourceVehicles;
    for (let q = 1; q <= sourceVehicles; q += 1) {
      if (postSourcePct(q) <= 80) {
        minToExitRed = q;
        break;
      }
    }
  }
  let minToExitAmber = 0;
  if (destIsAmber) {
    minToExitAmber = effectiveDestSlots;
    for (let q = 1; q <= effectiveDestSlots; q += 1) {
      if (postDestPct(q) >= 20) {
        minToExitAmber = q;
        break;
      }
    }
  }
  const minToClearAlert = Math.max(minToExitRed, minToExitAmber);

  let maxKeepSourceGreen = 0;
  for (let q = 1; q <= physicalMax; q += 1) {
    if (postSourcePct(q) >= 22) maxKeepSourceGreen = q;
    else break;
  }
  let maxKeepDestGreen = 0;
  for (let q = 1; q <= physicalMax; q += 1) {
    if (postDestPct(q) <= 78) maxKeepDestGreen = q;
    else break;
  }
  if ((sourceIsRed || destIsAmber) && maxKeepDestGreen < minToClearAlert) {
    for (let q = maxKeepDestGreen + 1; q <= physicalMax; q += 1) {
      if (postDestPct(q) <= 80) maxKeepDestGreen = q;
      else break;
    }
  }

  const hardGreenMax = Math.min(physicalMax, maxKeepSourceGreen, maxKeepDestGreen);
  if (hardGreenMax < 1) return 0;

  const baseSourceSlots = Math.max(1, postSourceSlots(0));
  const equalizeK = Math.max(
    1,
    Math.round((sourceVehicles * effectiveDestSlots - destVehicles * baseSourceSlots) / (baseSourceSlots + effectiveDestSlots)),
  );
  const kSource50 = Math.max(0, Math.round(sourceVehicles - 0.50 * baseSourceSlots));
  const kDest50 = Math.max(0, Math.round(0.50 * effectiveDestSlots - destVehicles));

  if (!sourceIsRed && !destIsAmber) {
    const comfortFromSource = Math.max(0, Math.floor(sourceVehicles - 0.40 * baseSourceSlots));
    const comfortToDest = Math.max(0, Math.floor(0.60 * effectiveDestSlots - destVehicles));
    const preventiveQty = Math.min(hardGreenMax, comfortFromSource, comfortToDest, equalizeK);
    return preventiveQty >= 2 ? preventiveQty : 0;
  }

  let desiredK = equalizeK;
  if (sourceIsRed && !destIsAmber) {
    desiredK = Math.max(equalizeK, Math.min(kSource50, maxKeepDestGreen));
  } else if (destIsAmber && !sourceIsRed) {
    desiredK = Math.max(equalizeK, Math.min(kDest50, maxKeepSourceGreen));
  } else {
    desiredK = Math.max(equalizeK, Math.round((kSource50 + kDest50) / 2));
  }
  desiredK = Math.max(desiredK, minToClearAlert);

  const finalQty = Math.min(desiredK, hardGreenMax);
  if (finalQty === 1 && minToClearAlert > 1) return 0;
  return Math.max(0, finalQty);
}

export function selectBestDispatchPlan(hubs, options = {}) {
  const allowPreventive = Boolean(options.allowPreventive);
  const candidates = [];

  for (const source of hubs) {
    for (const dest of hubs) {
      if (source.id === dest.id) continue;
      const sourceIsRed = source.utilization > 80;
      const destIsAmber = dest.utilization < 20;
      if (!sourceIsRed && !destIsAmber && !allowPreventive) continue;

      const quantity = calculateBalancedDispatch(source, dest, { allowPreventive });
      if (quantity < 1) continue;

      const sourceSlotsAfter = (source.totalVehicles - quantity)
        + Math.max(0, (source.freeParking ?? 0) + quantity - (source.unheldIncomingPersonal ?? 0))
        + (source.freeChargers ?? 0);
      const destEffParking = Math.max(0, (dest.freeParking ?? 0) - (dest.unheldIncomingPersonal ?? 0));
      const destSlotsAfter = dest.totalVehicles + destEffParking + (dest.freeChargers ?? 0);

      const afterSourcePct = sourceSlotsAfter > 0
        ? Math.round(((source.totalVehicles - quantity) / sourceSlotsAfter) * 100)
        : 0;
      const afterDestPct = destSlotsAfter > 0
        ? Math.round(((dest.totalVehicles + quantity) / destSlotsAfter) * 100)
        : 0;

      const clearsSource = !sourceIsRed || afterSourcePct <= 80;
      const clearsDest = !destIsAmber || afterDestPct >= 20;
      const clearsAlert = clearsSource && clearsDest;
      const fixesDualImbalance = sourceIsRed && destIsAmber && clearsAlert;
      const severityScore = (sourceIsRed ? source.utilization - 80 : 0) + (destIsAmber ? 20 - dest.utilization : 0);
      const deviationFrom50 = Math.abs(afterSourcePct - 50) + Math.abs(afterDestPct - 50);

      candidates.push({
        source,
        dest,
        quantity,
        afterSourcePct,
        afterDestPct,
        clearsAlert,
        fixesDualImbalance,
        isImbalance: sourceIsRed || destIsAmber,
        severityScore,
        deviationFrom50,
      });
    }
  }

  if (!candidates.length) return null;

  candidates.sort((a, b) => (
    Number(b.isImbalance) - Number(a.isImbalance)
    || Number(b.fixesDualImbalance) - Number(a.fixesDualImbalance)
    || Number(b.clearsAlert) - Number(a.clearsAlert)
    || b.severityScore - a.severityScore
    || b.quantity - a.quantity
    || a.deviationFrom50 - b.deviationFrom50
  ));

  return candidates[0];
}

function transactionCode(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${randomInt(0, 0x1000000).toString(16).padStart(6, "0").toUpperCase()}`;
}

async function releaseReservation(client, reservation) {
  if (reservation.resource_kind === "vehicle" && reservation.vehicle_id) {
    await client.query(
      `UPDATE vehicles SET status = CASE WHEN battery < 20 THEN 'low_battery' ELSE 'ready' END
       WHERE id = $1 AND status = 'reserved'`,
      [reservation.vehicle_id],
    );
    if (reservation.destination_parking_held && reservation.destination_hub_id) {
      await client.query(
        "UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1",
        [reservation.destination_hub_id],
      );
    }
  } else if (reservation.resource_kind === "parking") {
    await client.query("UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1", [reservation.hub_id]);
    if (reservation.owned_vehicle_id) {
      await client.query(
        `UPDATE owned_vehicles
         SET hub_id = CASE WHEN last_seen_at IS NULL THEN NULL ELSE hub_id END,
             updated_at = now()
         WHERE id = $1 AND status NOT IN ('queued', 'charging')`,
        [reservation.owned_vehicle_id],
      );
    }
  } else if (reservation.resource_kind === "charging") {
    await client.query("UPDATE hubs SET free_chargers = free_chargers + 1 WHERE id = $1", [reservation.hub_id]);
    if (reservation.owned_vehicle_id) {
      await client.query(
        `UPDATE owned_vehicles
         SET hub_id = CASE WHEN last_seen_at IS NULL THEN NULL ELSE hub_id END,
             updated_at = now()
         WHERE id = $1 AND status NOT IN ('queued', 'charging')`,
        [reservation.owned_vehicle_id],
      );
    }
  }
}

async function reservationHoldMinutes(client, userId, hub) {
  const location = await client.query(
    "SELECT latitude, longitude FROM user_locations WHERE user_id = $1",
    [userId],
  );
  if (!location.rowCount) return MIN_HOLD_MINUTES;

  const userPoint = {
    latitude: Number(location.rows[0].latitude),
    longitude: Number(location.rows[0].longitude),
  };
  const hubPoint = {
    latitude: Number(hub.latitude),
    longitude: Number(hub.longitude),
  };

  const route = shortestRoadPath(userPoint, hubPoint);
  const distanceKm = route?.distanceKm ?? haversineKm(userPoint, hubPoint);
  return estimateHoldMinutes(distanceKm);
}

export async function findChargingRecommendation(location) {
  if (location.latitude === null || location.longitude === null) {
    return { hub: null, route: null, reason: "vehicle-location-unavailable" };
  }
  const result = await pool.query(
    `SELECT id, name, area, latitude, longitude, free_chargers
     FROM hubs WHERE free_chargers > 0`,
  );
  const nearest = nearestHubs(location, result.rows, "charging")[0];
  if (!nearest) return { hub: null, route: null, reason: "no-available-chargers" };

  const destination = {
    latitude: Number(nearest.latitude),
    longitude: Number(nearest.longitude),
  };
  const route = shortestRoadPath(location, destination);
  return {
    hub: {
      id: nearest.id,
      name: nearest.name,
      area: nearest.area,
      freeChargers: nearest.free_chargers,
      straightLineDistanceKm: nearest.distanceKm,
    },
    route: route ? {
      ...route,
      purpose: "low-battery",
      origin: { ...location, name: "Vị trí xe" },
      destination: { id: nearest.id, name: nearest.name, ...destination },
    } : null,
    reason: route ? null : "route-unavailable",
  };
}

async function selectDestinationHubForVehicle(client, startHubId, requestedDestinationHubId) {
  if (requestedDestinationHubId && requestedDestinationHubId !== startHubId) {
    const requested = await client.query(
      "SELECT id, free_parking FROM hubs WHERE id = $1 FOR UPDATE",
      [requestedDestinationHubId],
    );
    if (requested.rowCount) return requested.rows[0];
  }
  const fallback = await client.query(
    `SELECT id, free_parking FROM hubs
     WHERE id <> $1
     ORDER BY (id = 'campus') DESC, free_parking DESC, id
     LIMIT 1 FOR UPDATE`,
    [startHubId],
  );
  return fallback.rows[0] || null;
}

async function promoteReservationQueue(hubId, kind) {
  while (true) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const hub = await client.query(
        `SELECT id, latitude, longitude, free_parking, free_chargers
         FROM hubs WHERE id = $1 FOR UPDATE`,
        [hubId],
      );
      if (!hub.rowCount) {
        await client.query("COMMIT");
        return;
      }
      const waiting = await client.query(
        `SELECT id, user_id, destination_hub_id, owned_vehicle_id FROM reservations
         WHERE hub_id = $1 AND resource_kind = $2 AND status = 'queued'
           AND expires_at > now()
         ORDER BY created_at, id
         FOR UPDATE SKIP LOCKED LIMIT 1`,
        [hubId, kind],
      );
      if (!waiting.rowCount) {
        await client.query("COMMIT");
        return;
      }

      let vehicleId = null;
      let destinationHubId = waiting.rows[0].destination_hub_id;
      let destinationParkingHeld = false;
      if (kind === "vehicle") {
        const vehicle = await client.query(
          `SELECT id FROM vehicles WHERE hub_id = $1 AND status = 'ready' AND battery > 50
           ORDER BY battery DESC, last_used_at ASC NULLS FIRST, id
           LIMIT 1 FOR UPDATE SKIP LOCKED`,
          [hubId],
        );
        if (!vehicle.rowCount) {
          await client.query("COMMIT");
          return;
        }
        const destHub = await selectDestinationHubForVehicle(client, hubId, destinationHubId);
        if (destHub) {
          destinationHubId = destHub.id;
          if (destHub.free_parking > 0) {
            await client.query("UPDATE hubs SET free_parking = free_parking - 1 WHERE id = $1", [destHub.id]);
            destinationParkingHeld = true;
          }
        }
        vehicleId = vehicle.rows[0].id;
        await client.query("UPDATE vehicles SET status = 'reserved' WHERE id = $1", [vehicleId]);
      } else {
        const column = kind === "parking" ? "free_parking" : "free_chargers";
        if (hub.rows[0][column] < 1) {
          await client.query("COMMIT");
          return;
        }
        await client.query(`UPDATE hubs SET ${column} = ${column} - 1 WHERE id = $1`, [hubId]);
        if (waiting.rows[0].owned_vehicle_id) {
          await client.query(
            "UPDATE owned_vehicles SET hub_id = $2, updated_at = now() WHERE id = $1",
            [waiting.rows[0].owned_vehicle_id, hubId],
          );
        }
      }

      const holdMinutes = await reservationHoldMinutes(client, waiting.rows[0].user_id, hub.rows[0]);
      await client.query(
        `UPDATE reservations SET status = 'held', vehicle_id = $2,
           destination_hub_id = $3, destination_parking_held = $4,
           expires_at = now() + ($5 * interval '1 minute')
         WHERE id = $1`,
        [waiting.rows[0].id, vehicleId, destinationHubId, destinationParkingHeld, holdMinutes],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

export async function promoteReservationQueues() {
  const result = await pool.query(
    `SELECT DISTINCT hub_id, resource_kind FROM reservations
     WHERE status = 'queued' AND expires_at > now()
     ORDER BY hub_id, resource_kind`,
  );
  for (const queue of result.rows) {
    await promoteReservationQueue(queue.hub_id, queue.resource_kind);
  }
}

export async function expireReservations() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const expired = await client.query(
      `SELECT id, user_id, hub_id, vehicle_id, owned_vehicle_id, resource_kind, status,
         destination_hub_id, destination_parking_held
       FROM reservations
       WHERE status IN ('held', 'queued') AND expires_at <= now()
       FOR UPDATE SKIP LOCKED`,
    );
    for (const reservation of expired.rows) {
      if (reservation.status === "held") {
        await releaseReservation(client, reservation);
        // NIFR-04: Quá thời hạn giữ chỗ mà không check-in: Tự động trừ 20 điểm uy tín
        await client.query(
          "UPDATE users SET trust_score = GREATEST(0, trust_score - $2) WHERE id = $1",
          [reservation.user_id, RESERVATION_EXPIRY_PENALTY],
        );
      }
      await client.query("UPDATE reservations SET status = 'expired' WHERE id = $1", [reservation.id]);
    }
    await client.query("COMMIT");
    return expired.rowCount;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function expireUserReservation(client, userId) {
  const current = await client.query(
    `SELECT id, user_id, hub_id, vehicle_id, owned_vehicle_id, resource_kind, status,
       destination_hub_id, destination_parking_held
     FROM reservations
     WHERE user_id = $1 AND status IN ('held', 'queued') AND expires_at <= now()
     FOR UPDATE`,
    [userId],
  );
  for (const reservation of current.rows) {
    if (reservation.status === "held") {
      await releaseReservation(client, reservation);
      // NIFR-04: Quá thời hạn giữ chỗ mà không check-in: Tự động trừ 20 điểm uy tín
      await client.query(
        "UPDATE users SET trust_score = GREATEST(0, trust_score - $2) WHERE id = $1",
        [reservation.user_id, RESERVATION_EXPIRY_PENALTY],
      );
    }
    await client.query("UPDATE reservations SET status = 'expired' WHERE id = $1", [reservation.id]);
  }
}

export async function getStudentState(userId) {
  await expireReservations();
  await promoteReservationQueues();
  const [user, reservation, trip, ownedVehicles, chargingSessions] = await Promise.all([
    pool.query("SELECT trust_score, wallet_balance FROM users WHERE id = $1", [userId]),
    pool.query(
      `SELECT r.id, r.reservation_code, r.resource_kind, r.hub_id, r.vehicle_id,
         r.owned_vehicle_id, ov.name AS owned_vehicle_name, ov.device_id AS owned_device_id,
         r.destination_hub_id, dest_hub.name AS destination_hub_name,
         r.created_at, r.expires_at, r.status
       FROM reservations r
       LEFT JOIN hubs dest_hub ON dest_hub.id = r.destination_hub_id
       LEFT JOIN owned_vehicles ov ON ov.id = r.owned_vehicle_id
       WHERE r.user_id = $1 AND r.status IN ('held', 'queued')`,
      [userId],
    ),
    pool.query(
      `SELECT t.id, t.started_at, t.vehicle_id, t.start_hub_id, t.destination_hub_id,
         t.expected_duration_minutes, t.anomaly_alerted, t.assigned_bay,
         start_hub.name AS start_hub_name, destination_hub.name AS destination_hub_name,
         destination_hub.latitude AS dest_lat, destination_hub.longitude AS dest_lng,
         v.latitude, v.longitude, v.status AS vehicle_status,
         CASE WHEN t.demo_low_battery THEN 18 ELSE v.battery END AS battery,
         t.charging_requested
       FROM trips t
       JOIN hubs start_hub ON start_hub.id = t.start_hub_id
       JOIN hubs destination_hub ON destination_hub.id = t.destination_hub_id
       JOIN vehicles v ON v.id = t.vehicle_id
       WHERE t.user_id = $1 AND t.ended_at IS NULL`,
      [userId],
    ),
    listOwnedVehicles(userId),
    listStudentChargingSessions(userId),
  ]);
  if (!user.rowCount) throw new Error("User account no longer exists.");

  const currentReservation = reservation.rows[0];
  const currentTrip = trip.rows[0];

  let assignedBay = currentTrip?.assigned_bay || null;
  let isNearDestination = false;
  let distanceToDestinationKm = null;
  if (currentTrip) {
    if (currentTrip.latitude !== null && currentTrip.longitude !== null && currentTrip.dest_lat !== null && currentTrip.dest_lng !== null) {
      distanceToDestinationKm = haversineKm(
        { latitude: Number(currentTrip.latitude), longitude: Number(currentTrip.longitude) },
        { latitude: Number(currentTrip.dest_lat), longitude: Number(currentTrip.dest_lng) },
      );
    } else {
      const elapsedMin = (Date.now() - new Date(currentTrip.started_at).getTime()) / 60_000;
      if (elapsedMin >= (currentTrip.expected_duration_minutes || 10) * 0.7) {
        distanceToDestinationKm = 0.2;
      }
    }
    // UC01 Bước 7: Giữ capacity trước, khi xe đến gần Hub đích (<= 350m) mới chỉ định vị trí physical bay cụ thể
    if (distanceToDestinationKm !== null && distanceToDestinationKm <= 0.35) {
      isNearDestination = true;
      if (!assignedBay) {
        const idSum = String(currentTrip.id).replace(/\D/g, "").slice(-3);
        const bayNum = (Number(idSum || 3) % 8) + 1;
        assignedBay = `Ô P-0${bayNum}`;
        await pool.query("UPDATE trips SET assigned_bay = $1 WHERE id = $2 AND assigned_bay IS NULL", [assignedBay, currentTrip.id]).catch(() => { });
      }
    }
  }

  const chargingRecommendation = currentTrip && currentTrip.battery < 20
    ? await findChargingRecommendation({
      latitude: currentTrip.latitude === null ? null : Number(currentTrip.latitude),
      longitude: currentTrip.longitude === null ? null : Number(currentTrip.longitude),
    })
    : null;
  const queuePosition = currentReservation?.status === "queued"
    ? Number((await pool.query(
      `SELECT count(*)::int + 1 AS position FROM reservations
       WHERE hub_id = $1 AND resource_kind = $2 AND status = 'queued'
         AND (created_at, id) <= ($3, $4)`,
      [
        currentReservation.hub_id,
        currentReservation.resource_kind,
        currentReservation.created_at,
        currentReservation.id,
      ],
    )).rows[0].position)
    : null;
  return {
    trust: Number(user.rows[0].trust_score),
    walletBalance: Number(user.rows[0].wallet_balance),
    reservation: currentReservation ? {
      id: currentReservation.id,
      kind: currentReservation.resource_kind,
      hubId: currentReservation.hub_id,
      vehicleId: currentReservation.vehicle_id,
      ownedVehicleId: currentReservation.owned_vehicle_id || null,
      ownedVehicleName: currentReservation.owned_vehicle_name || null,
      ownedDeviceId: currentReservation.owned_device_id || null,
      destinationHubId: currentReservation.destination_hub_id,
      destinationHubName: currentReservation.destination_hub_name,
      code: currentReservation.reservation_code,
      status: currentReservation.status,
      queuePosition,
      createdAt: new Date(currentReservation.created_at).getTime(),
      expiresAt: new Date(currentReservation.expires_at).getTime(),
    } : null,
    trip: currentTrip ? {
      id: currentTrip.id,
      startHubId: currentTrip.start_hub_id,
      destinationHubId: currentTrip.destination_hub_id,
      from: currentTrip.start_hub_name,
      to: currentTrip.destination_hub_name,
      vehicleId: currentTrip.vehicle_id,
      vehicleStatus: currentTrip.vehicle_status,
      battery: currentTrip.battery,
      expectedDurationMinutes: currentTrip.expected_duration_minutes,
      startedAt: new Date(currentTrip.started_at).getTime(),
      anomalyAlerted: currentTrip.anomaly_alerted,
      chargeRequested: currentTrip.charging_requested,
      chargingRecommendation,
      assignedBay,
      isNearDestination,
      distanceToDestinationKm: distanceToDestinationKm !== null ? Number(distanceToDestinationKm.toFixed(2)) : null,
    } : null,
    ownedVehicles,
    chargingSessions,
  };
}

export async function createReservation(userId, { hubId, kind, destinationHubId, ownedVehicleId }) {
  const client = await pool.connect();
  let reservation;
  let ownedVehicleInfo = null;
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    await expireUserReservation(client, userId);

    const activeTrip = await client.query(
      "SELECT 1 FROM trips WHERE user_id = $1 AND ended_at IS NULL",
      [userId],
    );
    if (activeTrip.rowCount) {
      const error = new Error("Bạn đang có chuyến đi chưa kết thúc.");
      error.status = 409;
      throw error;
    }
    const trust = await client.query("SELECT trust_score FROM users WHERE id = $1", [userId]);
    if (Number(trust.rows[0]?.trust_score) <= RESERVATION_EXPIRY_PENALTY) {
      const error = new Error(`Điểm uy tín cần lớn hơn ${RESERVATION_EXPIRY_PENALTY} để đặt dịch vụ.`);
      error.status = 403;
      throw error;
    }
    const existing = await client.query(
      "SELECT 1 FROM reservations WHERE user_id = $1 AND status IN ('held', 'queued')",
      [userId],
    );
    if (existing.rowCount) {
      const error = new Error("Bạn đang có một lượt đặt chỗ còn hiệu lực (Quota = 1).");
      error.status = 409;
      throw error;
    }
    const activeOwnedCharge = await client.query(
      `SELECT status FROM charging_sessions
       WHERE user_id = $1
         AND owned_vehicle_id IS NOT NULL
         AND (status IN ('queued', 'charging') OR (status = 'completed' AND pickup_deadline_at IS NOT NULL))
       LIMIT 1`,
      [userId],
    );
    if (activeOwnedCharge.rowCount) {
      const msg = activeOwnedCharge.rows[0].status === "completed"
        ? "Bạn có phương tiện cá nhân vừa sạc đầy đang chờ xác nhận lấy xe (Quota = 1). Vui lòng bấm 'Xác nhận đã lấy xe' tại mục Tài khoản trước khi đặt dịch vụ mới."
        : "Bạn đang có phương tiện cá nhân đang sạc hoặc xếp hàng sạc tại Hub (Quota = 1). Vui lòng hoàn tất và lấy xe trước khi đặt dịch vụ mới.";
      const error = new Error(msg);
      error.status = 409;
      throw error;
    }

    if (kind === "parking" || kind === "charging") {
      if (!ownedVehicleId) {
        const error = new Error("Vui lòng chọn phương tiện cá nhân bạn đang sử dụng trước khi đặt ô đỗ hoặc trụ sạc.");
        error.status = 400;
        throw error;
      }
      const ownedRes = await client.query(
        `SELECT id, name, device_id, battery, status
         FROM owned_vehicles
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [ownedVehicleId, userId],
      );
      if (!ownedRes.rowCount) {
        const error = new Error("Không tìm thấy phương tiện cá nhân đã chọn trong tài khoản của bạn.");
        error.status = 404;
        throw error;
      }
      const ownedVehicle = ownedRes.rows[0];
      if (["queued", "charging"].includes(ownedVehicle.status)) {
        const error = new Error("Phương tiện cá nhân này đang cắm sạc hoặc xếp hàng sạc tại Hub, không thể đặt thêm ô đỗ hoặc trụ sạc.");
        error.status = 409;
        throw error;
      }
      const waitingPickup = await client.query(
        `SELECT 1 FROM charging_sessions
         WHERE owned_vehicle_id = $1 AND status = 'completed' AND pickup_deadline_at IS NOT NULL
         LIMIT 1`,
        [ownedVehicle.id],
      );
      if (waitingPickup.rowCount) {
        const error = new Error("Phương tiện cá nhân này vừa sạc đầy và đang chờ xác nhận lấy xe. Vui lòng xác nhận lấy xe tại mục Tài khoản trước.");
        error.status = 409;
        throw error;
      }
      if (kind === "charging" && Number(ownedVehicle.battery) >= 100) {
        const error = new Error("Phương tiện cá nhân này đã đầy pin (100%).");
        error.status = 409;
        throw error;
      }
      ownedVehicleInfo = ownedVehicle;
    }

    const hubs = await client.query(
      "SELECT id, latitude, longitude, free_parking, free_chargers FROM hubs WHERE id = $1 FOR UPDATE",
      [hubId],
    );
    if (!hubs.rowCount) {
      const error = new Error("Không tìm thấy Hub.");
      error.status = 404;
      throw error;
    }

    const queuedAhead = await client.query(
      `SELECT 1 FROM reservations
       WHERE hub_id = $1 AND resource_kind = $2 AND status = 'queued'
       LIMIT 1`,
      [hubId, kind],
    );
    let canHoldNow = !queuedAhead.rowCount;
    let vehicleId = null;
    let resolvedDestinationHubId = null;
    let destinationParkingHeld = false;

    if (kind === "vehicle") {
      const destHub = await selectDestinationHubForVehicle(client, hubId, destinationHubId);
      resolvedDestinationHubId = destHub?.id || null;
      if (canHoldNow) {
        const vehicle = await client.query(
          `SELECT id FROM vehicles WHERE hub_id = $1 AND status = 'ready' AND battery > 50
           ORDER BY battery DESC, last_used_at ASC NULLS FIRST, id
           LIMIT 1 FOR UPDATE SKIP LOCKED`,
          [hubId],
        );
        if (!vehicle.rowCount) {
          canHoldNow = false;
        } else {
          vehicleId = vehicle.rows[0].id;
        }
      }
    } else {
      const column = kind === "parking" ? "free_parking" : "free_chargers";
      if (hubs.rows[0][column] < 1) canHoldNow = false;
    }

    let expiresAfterMinutes = 240;
    const status = canHoldNow ? "held" : "queued";
    if (canHoldNow) {
      if (vehicleId) {
        await client.query("UPDATE vehicles SET status = 'reserved' WHERE id = $1", [vehicleId]);
        if (resolvedDestinationHubId) {
          const destCheck = await client.query(
            "SELECT free_parking FROM hubs WHERE id = $1 FOR UPDATE",
            [resolvedDestinationHubId],
          );
          if (destCheck.rowCount && destCheck.rows[0].free_parking > 0) {
            await client.query(
              "UPDATE hubs SET free_parking = free_parking - 1 WHERE id = $1",
              [resolvedDestinationHubId],
            );
            destinationParkingHeld = true;
          }
        }
      } else {
        const column = kind === "parking" ? "free_parking" : "free_chargers";
        await client.query(`UPDATE hubs SET ${column} = ${column} - 1 WHERE id = $1`, [hubId]);
        if (ownedVehicleInfo) {
          await client.query(
            "UPDATE owned_vehicles SET hub_id = $2, updated_at = now() WHERE id = $1",
            [ownedVehicleInfo.id, hubId],
          );
        }
      }
      expiresAfterMinutes = await reservationHoldMinutes(client, userId, hubs.rows[0]);
    }
    const inserted = await client.query(
      `INSERT INTO reservations
         (user_id, hub_id, vehicle_id, owned_vehicle_id, destination_hub_id, destination_parking_held,
          resource_kind, reservation_code, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, now() + ($10 * interval '1 minute'))
       RETURNING id, reservation_code, resource_kind, hub_id, vehicle_id, owned_vehicle_id,
         destination_hub_id, created_at, expires_at, status`,
      [
        userId,
        hubId,
        vehicleId,
        ownedVehicleInfo?.id || null,
        resolvedDestinationHubId,
        destinationParkingHeld,
        kind,
        transactionCode("HB"),
        status,
        expiresAfterMinutes,
      ],
    );
    reservation = inserted.rows[0];
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  if (reservation.status === "queued") {
    await promoteReservationQueue(hubId, kind);
    const updated = await pool.query(
      `SELECT id, reservation_code, resource_kind, hub_id, vehicle_id, owned_vehicle_id,
         destination_hub_id, created_at, expires_at, status
       FROM reservations WHERE id = $1`,
      [reservation.id],
    );
    reservation = updated.rows[0];
  }
  const queuePosition = reservation.status === "queued"
    ? Number((await pool.query(
      `SELECT count(*)::int + 1 AS position FROM reservations
       WHERE hub_id = $1 AND resource_kind = $2 AND status = 'queued'
         AND (created_at, id) <= (
           SELECT created_at, id FROM reservations WHERE id = $3
         )`,
      [hubId, kind, reservation.id],
    )).rows[0].position)
    : null;
  return {
    id: reservation.id,
    kind: reservation.resource_kind,
    hubId: reservation.hub_id,
    destinationHubId: reservation.destination_hub_id,
    code: reservation.reservation_code,
    status: reservation.status,
    queuePosition,
    createdAt: new Date(reservation.created_at).getTime(),
    expiresAt: new Date(reservation.expires_at).getTime(),
    vehicleId: reservation.vehicle_id,
    ownedVehicleId: reservation.owned_vehicle_id || null,
    ownedVehicleName: ownedVehicleInfo?.name || null,
    ownedDeviceId: ownedVehicleInfo?.device_id || null,
  };
}

export async function cancelReservation(userId, reservationId) {
  const client = await pool.connect();
  let reservation;
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `SELECT id, hub_id, vehicle_id, owned_vehicle_id, resource_kind, status,
         destination_hub_id, destination_parking_held
       FROM reservations
       WHERE id = $1 AND user_id = $2 AND status IN ('held', 'queued') FOR UPDATE`,
      [reservationId, userId],
    );
    if (!result.rowCount) {
      const error = new Error("Không tìm thấy lượt đặt còn hiệu lực.");
      error.status = 404;
      throw error;
    }
    reservation = result.rows[0];
    if (reservation.status === "held") await releaseReservation(client, reservation);
    await client.query("UPDATE reservations SET status = 'cancelled' WHERE id = $1", [reservationId]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  await promoteReservationQueue(reservation.hub_id, reservation.resource_kind);
}

export async function startTrip(userId, reservationId, destinationHubId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const reservation = await client.query(
      `SELECT id, hub_id, vehicle_id, resource_kind, destination_hub_id, destination_parking_held
       FROM reservations
       WHERE id = $1 AND user_id = $2 AND status = 'held' AND expires_at > now()
       FOR UPDATE`,
      [reservationId, userId],
    );
    if (!reservation.rowCount || reservation.rows[0].resource_kind !== "vehicle") {
      const error = new Error("Lượt đặt xe không còn hiệu lực.");
      error.status = 409;
      throw error;
    }
    const resRow = reservation.rows[0];
    const vehicle = await client.query(
      "SELECT id, battery FROM vehicles WHERE id = $1 AND status = 'reserved' FOR UPDATE",
      [resRow.vehicle_id],
    );
    if (!vehicle.rowCount) {
      const error = new Error("Xe này không còn sẵn sàng.");
      error.status = 409;
      throw error;
    }

    const startHub = await client.query(
      "SELECT id, latitude, longitude FROM hubs WHERE id = $1 FOR UPDATE",
      [resRow.hub_id],
    );

    const targetDestId = destinationHubId && destinationHubId !== resRow.hub_id
      ? destinationHubId
      : resRow.destination_hub_id;
    let destination;
    if (targetDestId) {
      destination = await client.query(
        "SELECT id, latitude, longitude, free_parking FROM hubs WHERE id = $1 FOR UPDATE",
        [targetDestId],
      );
      if (!destination.rowCount) {
        const error = new Error("Hub đích không tồn tại.");
        error.status = 404;
        throw error;
      }
    } else {
      destination = await client.query(
        `SELECT id, latitude, longitude, free_parking FROM hubs
         WHERE id <> $1
         ORDER BY (id = 'campus') DESC, free_parking DESC, id
         LIMIT 1 FOR UPDATE`,
        [resRow.hub_id],
      );
    }
    if (!destination.rowCount) throw new Error("Trip destination is not configured.");
    const destRow = destination.rows[0];

    let tripParkingHeld = Boolean(resRow.destination_parking_held);
    if (resRow.destination_hub_id && resRow.destination_hub_id !== destRow.id && resRow.destination_parking_held) {
      await client.query(
        "UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1",
        [resRow.destination_hub_id],
      );
      tripParkingHeld = false;
    }
    if (!tripParkingHeld && destRow.free_parking > 0) {
      await client.query(
        "UPDATE hubs SET free_parking = free_parking - 1 WHERE id = $1",
        [destRow.id],
      );
      tripParkingHeld = true;
    }

    // Giải phóng ô đỗ tại Hub khởi hành khi xe rời trạm (UC01 bước 5)
    await client.query("UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1", [resRow.hub_id]);

    const route = startHub.rowCount
      ? shortestRoadPath(
        { latitude: Number(startHub.rows[0].latitude), longitude: Number(startHub.rows[0].longitude) },
        { latitude: Number(destRow.latitude), longitude: Number(destRow.longitude) },
      )
      : null;
    const expectedMinutes = estimateHoldMinutes(route?.distanceKm ?? null);

    await client.query("UPDATE vehicles SET status = 'in_use', updated_at = now() WHERE id = $1", [vehicle.rows[0].id]);
    await client.query(
      "UPDATE reservations SET status = 'started', destination_hub_id = $2 WHERE id = $1",
      [reservationId, destRow.id],
    );
    const trip = await client.query(
      `INSERT INTO trips
         (user_id, reservation_id, vehicle_id, start_hub_id, destination_hub_id,
          destination_parking_held, expected_duration_minutes)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [userId, reservationId, vehicle.rows[0].id, resRow.hub_id, destRow.id, tripParkingHeld, expectedMinutes],
    );
    await client.query("COMMIT");
    return trip.rows[0].id;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function completeTrip(userId, tripId) {
  const client = await pool.connect();
  let trustDelta = 2;
  try {
    await client.query("BEGIN");
    const trip = await client.query(
      `SELECT t.vehicle_id, t.destination_hub_id, t.started_at,
         t.expected_duration_minutes, t.destination_parking_held,
         v.battery, h.latitude, h.longitude
       FROM trips t JOIN vehicles v ON v.id = t.vehicle_id
       JOIN hubs h ON h.id = t.destination_hub_id
       WHERE t.id = $1 AND t.user_id = $2 AND t.ended_at IS NULL
       FOR UPDATE OF t, v`,
      [tripId, userId],
    );
    if (!trip.rowCount) {
      const error = new Error("Không tìm thấy chuyến đi đang hoạt động.");
      error.status = 404;
      throw error;
    }
    const activeTrip = trip.rows[0];
    const elapsedMinutes = (Date.now() - new Date(activeTrip.started_at).getTime()) / 60_000;
    const isLate = elapsedMinutes > Math.max(MAX_HOLD_MINUTES, activeTrip.expected_duration_minutes);

    await client.query("UPDATE trips SET ended_at = now() WHERE id = $1", [tripId]);
    await client.query(
      `UPDATE vehicles SET hub_id = $2, latitude = $3, longitude = $4,
       status = CASE
         WHEN status = 'maintenance' THEN 'maintenance'
         WHEN battery < 20 THEN 'low_battery'
         ELSE 'ready'
       END,
       last_used_at = now(),
       updated_at = now() WHERE id = $1`,
      [activeTrip.vehicle_id, activeTrip.destination_hub_id, activeTrip.latitude, activeTrip.longitude],
    );
    if (!activeTrip.destination_parking_held) {
      await client.query(
        "UPDATE hubs SET free_parking = GREATEST(0, free_parking - 1) WHERE id = $1",
        [activeTrip.destination_hub_id],
      );
    }
    if (isLate) {
      trustDelta = -LATE_TRIP_PENALTY;
      await client.query(
        "UPDATE users SET trust_score = GREATEST(0, trust_score - $2) WHERE id = $1",
        [userId, LATE_TRIP_PENALTY],
      );
    } else {
      await client.query("UPDATE users SET trust_score = LEAST(100, trust_score + 2) WHERE id = $1", [userId]);
    }
    await activateTripCharging(client, tripId);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  await scheduleChargingQueues();
  await promoteReservationQueues();
  return { trustBonus: trustDelta };
}

export async function monitorActiveTrips() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const staleTrips = await client.query(
      `SELECT t.id, t.user_id, t.vehicle_id, t.started_at, t.expected_duration_minutes,
         start_hub.name AS start_name, dest_hub.name AS dest_name,
         v.latitude, v.longitude, v.updated_at,
         (v.updated_at < now() - interval '10 minutes') AS signal_lost,
         (now() > t.started_at + (t.expected_duration_minutes * 3) * interval '1 minute') AS exceeded_three_times
       FROM trips t
       JOIN vehicles v ON v.id = t.vehicle_id
       JOIN hubs start_hub ON start_hub.id = t.start_hub_id
       JOIN hubs dest_hub ON dest_hub.id = t.destination_hub_id
       WHERE t.ended_at IS NULL AND NOT t.anomaly_alerted
         AND (
           v.updated_at < now() - interval '10 minutes'
           OR now() > t.started_at + (t.expected_duration_minutes * 3) * interval '1 minute'
         )
       FOR UPDATE OF t SKIP LOCKED`,
    );
    for (const trip of staleTrips.rows) {
      await client.query("UPDATE trips SET anomaly_alerted = true WHERE id = $1", [trip.id]);
      const gpsText = Number.isFinite(Number(trip.latitude)) && Number.isFinite(Number(trip.longitude))
        ? `GPS cuối (${Number(trip.latitude).toFixed(5)}, ${Number(trip.longitude).toFixed(5)})`
        : "Chưa rõ tọa độ";
      const title = trip.exceeded_three_times
        ? `Cảnh báo quá 3x thời gian dự kiến · ${trip.vehicle_id}`
        : `Mất tín hiệu / dừng quá lâu · ${trip.vehicle_id}`;
      const description = trip.exceeded_three_times
        ? `Xe ${trip.vehicle_id} vượt quá 3 lần thời gian di chuyển dự kiến (${trip.expected_duration_minutes} phút). Cần xác minh an toàn lộ trình.`
        : `Xe ${trip.vehicle_id} mất tín hiệu định vị quá 10 phút trên hành trình. Cần liên hệ sinh viên để xác nhận tình trạng an toàn.`;
      await client.query(
        `INSERT INTO incidents (incident_code, user_id, vehicle_id, title, description, location, severity)
         VALUES ($1, $2, $3, $4, $5, $6, 'critical')`,
        [
          transactionCode("ANM"),
          trip.user_id,
          trip.vehicle_id,
          title,
          description,
          `${trip.start_name} → ${trip.dest_name} · ${gpsText}`,
        ],
      );
    }
    await client.query("COMMIT");
    return staleTrips.rowCount;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function completeReservation(userId, reservationId) {
  const client = await pool.connect();
  let reservation;
  let chargingCommand = null;
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const result = await client.query(
      `SELECT id, hub_id, vehicle_id, owned_vehicle_id, resource_kind, destination_hub_id, destination_parking_held
       FROM reservations
       WHERE id = $1 AND user_id = $2 AND status = 'held' AND expires_at > now()
       FOR UPDATE`,
      [reservationId, userId],
    );
    if (!result.rowCount || result.rows[0].resource_kind === "vehicle") {
      const error = new Error("Không tìm thấy lượt đặt dịch vụ còn hiệu lực.");
      error.status = 404;
      throw error;
    }
    reservation = result.rows[0];
    if (reservation.resource_kind === "charging" && reservation.owned_vehicle_id) {
      const owned = await client.query(
        `SELECT id, device_id, battery, battery_capacity_kwh, status
         FROM owned_vehicles WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [reservation.owned_vehicle_id, userId],
      );
      if (!owned.rowCount) {
        const error = new Error("Không tìm thấy phương tiện cá nhân đã xác nhận cho lượt đặt này.");
        error.status = 404;
        throw error;
      }
      const ov = owned.rows[0];
      if (["queued", "charging"].includes(ov.status) || Number(ov.battery) >= 100) {
        await releaseReservation(client, reservation);
        await client.query("UPDATE reservations SET status = 'completed' WHERE id = $1", [reservationId]);
      } else {
        const inserted = await client.query(
          `INSERT INTO charging_sessions
             (user_id, hub_id, owned_vehicle_id, status, deadline_at, started_at,
              battery_start, battery_current, target_battery, battery_capacity_kwh)
           VALUES ($1, $2, $3, 'charging', now() + interval '4 hours', now(), $4, $4, 100, $5)
           RETURNING id, battery_current, battery_capacity_kwh, target_battery, started_at`,
          [userId, reservation.hub_id, ov.id, ov.battery, ov.battery_capacity_kwh],
        );
        await client.query(
          "UPDATE owned_vehicles SET status = 'charging', hub_id = $2, updated_at = now() WHERE id = $1",
          [ov.id, reservation.hub_id],
        );
        await client.query("UPDATE reservations SET status = 'completed' WHERE id = $1", [reservationId]);
        const s = inserted.rows[0];
        chargingCommand = {
          sessionId: s.id,
          vehicleKind: "owned",
          vehicleId: null,
          deviceId: ov.device_id,
          battery: s.battery_current,
          batteryCapacityKwh: Number(s.battery_capacity_kwh),
          targetBattery: s.target_battery,
          startedAt: new Date(s.started_at).getTime(),
        };
      }
    } else {
      await releaseReservation(client, reservation);
      await client.query("UPDATE reservations SET status = 'completed' WHERE id = $1", [reservationId]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  if (chargingCommand) {
    try {
      await publishMqtt(
        `hubly/charging/command/start/${chargingCommand.sessionId}`,
        chargingCommand,
        { retain: true },
      );
    } catch (error) {
      process.stderr.write(`Unable to send owned charging command ${chargingCommand.sessionId}: ${error.message}\n`);
    }
    return { startedCharging: true, sessionId: chargingCommand.sessionId };
  }
  await promoteReservationQueue(reservation.hub_id, reservation.resource_kind);
  return { startedCharging: false };
}

export function calculateTrustCredit(amountVnd, currentTrust) {
  if (!Number.isSafeInteger(amountVnd) || amountVnd < 1000 || amountVnd > 200_000_000) {
    const error = new Error("Nhập số tiền từ 1.000đ đến 200.000.000đ.");
    error.status = 400;
    throw error;
  }
  const points = Math.min(amountVnd / 2000, Math.max(0, 100 - Number(currentTrust)));
  if (!points) {
    const error = new Error("Điểm uy tín đã đạt mức tối đa 100.");
    error.status = 409;
    throw error;
  }
  return Math.round(points * 100) / 100;
}

export async function createDemoTrustCredit(userId, amountVnd) {
  if (!Number.isSafeInteger(amountVnd) || amountVnd < 1000 || amountVnd > 200_000_000) {
    const error = new Error("Nhập số tiền từ 1.000đ đến 200.000.000đ.");
    error.status = 400;
    throw error;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const user = await client.query("SELECT trust_score FROM users WHERE id = $1 FOR UPDATE", [userId]);
    if (!user.rowCount) {
      const error = new Error("Không tìm thấy tài khoản.");
      error.status = 404;
      throw error;
    }
    const trustPoints = calculateTrustCredit(amountVnd, user.rows[0].trust_score);
    const reference = transactionCode("MNT");
    await client.query("UPDATE users SET trust_score = LEAST(100, trust_score + $2) WHERE id = $1", [userId, trustPoints]);
    await client.query(
      `INSERT INTO wallet_transactions (user_id, transaction_code, amount_vnd, trust_points)
       VALUES ($1, $2, $3, $4)`,
      [userId, reference, amountVnd, trustPoints],
    );
    await client.query("COMMIT");
    return { reference, amountVnd, trustPoints, trust: Math.min(100, Number(user.rows[0].trust_score) + trustPoints) };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listWalletTransactions(userId) {
  const result = await pool.query(
    `SELECT transaction_code AS reference, amount_vnd, trust_points, created_at
     FROM wallet_transactions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10`,
    [userId],
  );
  return result.rows.map((row) => ({
    reference: row.reference,
    amountVnd: Number(row.amount_vnd),
    trustPoints: Number(row.trust_points),
    createdAt: new Date(row.created_at).getTime(),
  }));
}

export async function createIncident(userId, input = "") {
  const description = typeof input === "string" ? input : input?.description || "";
  const breakdownType = typeof input === "object" ? input?.breakdownType || "midroute" : "midroute";

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const trip = await client.query(
      `SELECT t.id, t.vehicle_id, t.destination_hub_id, t.destination_parking_held,
         start_hub.name AS start_name, destination_hub.name AS destination_name,
         v.latitude, v.longitude
       FROM trips t
       JOIN hubs start_hub ON start_hub.id = t.start_hub_id
       JOIN hubs destination_hub ON destination_hub.id = t.destination_hub_id
       JOIN vehicles v ON v.id = t.vehicle_id
       WHERE t.user_id = $1 AND t.ended_at IS NULL
       FOR UPDATE OF t, v`,
      [userId],
    );

    let vehicleId = null;
    let emergencyHubId = null;
    let emergencyHubName = null;
    let emergencySlotHeld = false;
    let location = "Báo cáo từ ứng dụng sinh viên";
    let title = "Báo sự cố tại Hub";
    let finalDescription = description;

    if (trip.rowCount) {
      const activeTrip = trip.rows[0];
      vehicleId = activeTrip.vehicle_id;

      if (breakdownType === "midroute") {
        // Hỏng giữa đường: Xe dừng an toàn tại chỗ trên đường, giải phóng ô đỗ giữ trước, chờ thu hồi
        if (activeTrip.destination_parking_held && activeTrip.destination_hub_id) {
          await client.query(
            "UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1",
            [activeTrip.destination_hub_id],
          );
        }
        await client.query("UPDATE vehicles SET status = 'maintenance', updated_at = now() WHERE id = $1", [vehicleId]);
        await client.query(
          "UPDATE trips SET ended_at = now(), destination_parking_held = false WHERE id = $1",
          [activeTrip.id],
        );
        title = `Báo hỏng xe giữa đường ${vehicleId}`;
        location = `Hỏng trên tuyến: ${activeTrip.start_name} → ${activeTrip.destination_name} · ${vehicleId}`;
        finalDescription = `Phương tiện gặp sự cố dừng an toàn trên đường chờ xe cứu hộ thu hồi. Không trừ điểm uy tín sinh viên.${description ? ` Ghi chú: ${description}` : ""}`;
      } else {
        // Báo hỏng đưa xe về Hub gần nhất và khóa 1 ô khẩn cấp
        title = `Báo sự cố phương tiện ${vehicleId}`;
        const allHubs = await client.query(
          `SELECT id, name, latitude, longitude, free_parking, free_chargers
           FROM hubs WHERE free_parking > 0 OR free_chargers > 0
           ORDER BY id FOR UPDATE`,
        );
        if (allHubs.rowCount) {
          const hasGps = activeTrip.latitude !== null && activeTrip.longitude !== null
            && Number.isFinite(Number(activeTrip.latitude)) && Number.isFinite(Number(activeTrip.longitude));
          const vehiclePoint = hasGps
            ? { latitude: Number(activeTrip.latitude), longitude: Number(activeTrip.longitude) }
            : null;
          const sorted = allHubs.rows
            .map((hub) => ({
              ...hub,
              distanceKm: vehiclePoint
                ? haversineKm(vehiclePoint, { latitude: Number(hub.latitude), longitude: Number(hub.longitude) })
                : (hub.id === activeTrip.destination_hub_id ? 0 : 999),
            }))
            .sort((a, b) => a.distanceKm - b.distanceKm || a.id.localeCompare(b.id));
          const nearestHub = sorted[0];
          emergencyHubId = nearestHub.id;
          emergencyHubName = nearestHub.name;

          if (nearestHub.free_parking > 0) {
            await client.query("UPDATE hubs SET free_parking = free_parking - 1 WHERE id = $1", [nearestHub.id]);
            emergencySlotHeld = true;
          } else if (nearestHub.free_chargers > 0) {
            await client.query("UPDATE hubs SET free_chargers = free_chargers - 1 WHERE id = $1", [nearestHub.id]);
            emergencySlotHeld = true;
          }

          if (activeTrip.destination_parking_held && activeTrip.destination_hub_id) {
            await client.query(
              "UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1",
              [activeTrip.destination_hub_id],
            );
          }
          await client.query(
            "UPDATE trips SET destination_hub_id = $2, destination_parking_held = $3 WHERE id = $1",
            [activeTrip.id, nearestHub.id, emergencySlotHeld],
          );
        }

        await client.query("UPDATE vehicles SET status = 'maintenance', updated_at = now() WHERE id = $1", [vehicleId]);

        location = emergencyHubName
          ? `${activeTrip.start_name} → Khẩn cấp về ${emergencyHubName} · ${vehicleId}`
          : `${activeTrip.start_name} → ${activeTrip.destination_name} · ${vehicleId}`;
        const prefix = emergencyHubName
          ? `Đã tạm khóa 1 chỗ đỗ khẩn cấp tại ${emergencyHubName} và điều hướng xe ${vehicleId} về trạm chờ kỹ thuật viên.`
          : `Tất cả Hub lân cận đều đã kín chỗ, cần điều động kỹ thuật viên cứu hộ lưu động cho xe ${vehicleId}.`;
        finalDescription = description ? `${prefix} Ghi chú: ${description}` : prefix;
      }
    }

    const incidentCode = transactionCode("INC");
    const result = await client.query(
      `INSERT INTO incidents
         (incident_code, user_id, vehicle_id, hub_id, emergency_slot_held,
          title, description, location, severity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'critical')
       RETURNING id, incident_code, vehicle_id, hub_id, title, description, location, severity, status, created_at`,
      [incidentCode, userId, vehicleId, emergencyHubId, emergencySlotHeld, title, finalDescription, location],
    );
    await client.query("COMMIT");
    return formatIncident(result.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function formatIncident(row) {
  return {
    id: row.id,
    code: row.incident_code,
    vehicleId: row.vehicle_id || null,
    hubId: row.hub_id || null,
    title: row.title,
    description: row.description,
    location: row.location,
    severity: row.severity,
    status: row.status === "resolved" ? "Đã xử lý" : row.status === "in_progress" ? "Đang xử lý" : "Mới tiếp nhận",
    time: new Date(row.created_at).toLocaleString("vi-VN"),
  };
}

export async function listIncidents() {
  const result = await pool.query(
    `SELECT id, incident_code, vehicle_id, hub_id, title, description, location, severity, status, created_at
     FROM incidents ORDER BY created_at DESC LIMIT 100`,
  );
  return result.rows.map(formatIncident);
}

export async function updateIncidentStatus(operatorId, incidentId, status) {
  const statuses = { "in-progress": "in_progress", resolved: "resolved" };
  const databaseStatus = statuses[status];
  if (!databaseStatus) {
    const error = new Error("Trạng thái sự cố không hợp lệ.");
    error.status = 400;
    throw error;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE incidents SET status = $2, assigned_to = $3, updated_at = now()
       WHERE id = $1
       RETURNING id, incident_code, vehicle_id, hub_id, emergency_slot_held,
         title, description, location, severity, status, created_at`,
      [incidentId, databaseStatus, operatorId],
    );
    if (!result.rowCount) {
      const error = new Error("Không tìm thấy sự cố.");
      error.status = 404;
      throw error;
    }
    const row = result.rows[0];
    if (databaseStatus === "resolved") {
      if (row.vehicle_id) {
        // Đóng các chuyến đi đang treo và giải phóng giữ chỗ nếu có
        const closedTrips = await client.query(
          `UPDATE trips SET ended_at = now(), destination_parking_held = false
           WHERE vehicle_id = $1 AND ended_at IS NULL
           RETURNING destination_hub_id`,
          [row.vehicle_id],
        );
        const targetHubId = row.hub_id || closedTrips.rows[0]?.destination_hub_id || null;
        if (targetHubId && closedTrips.rowCount > 0) {
          await client.query(
            `UPDATE vehicles v
             SET hub_id = h.id,
                 latitude = h.latitude,
                 longitude = h.longitude,
                 status = CASE WHEN v.battery < 20 THEN 'low_battery' ELSE 'ready' END,
                 updated_at = now()
             FROM hubs h
             WHERE v.id = $1 AND h.id = $2 AND v.status = 'maintenance'`,
            [row.vehicle_id, targetHubId],
          );
        } else {
          await client.query(
            `UPDATE vehicles
             SET status = CASE WHEN battery < 20 THEN 'low_battery' ELSE 'ready' END,
                 updated_at = now()
             WHERE id = $1 AND status = 'maintenance'`,
            [row.vehicle_id],
          );
        }
      }
    }
    await client.query("COMMIT");
    return formatIncident(row);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function autoProposeDispatches() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const activeApproved = await client.query(
      "SELECT 1 FROM dispatch_orders WHERE status = 'approved' LIMIT 1",
    );
    if (activeApproved.rowCount) {
      await client.query("COMMIT");
      return null;
    }

    const existingProposedRes = await client.query(
      `SELECT id, source_hub_id, destination_hub_id, quantity
       FROM dispatch_orders WHERE status = 'proposed'
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
    );

    const hubsResult = await client.query(
      `WITH stationed AS (
         SELECT hub_id,
           count(*) FILTER (WHERE status = 'ready' AND battery > 50)::int AS available_vehicles,
           count(*) FILTER (WHERE status = 'ready' AND battery >= 20)::int AS dispatchable_vehicles,
           count(*) FILTER (WHERE status NOT IN ('in_use', 'in_transit'))::int AS stationed_vehicles
         FROM vehicles
         GROUP BY hub_id
       ),
       incoming_dsp AS (
         SELECT d.destination_hub_id AS hub_id, count(dv.vehicle_id)::int AS cnt
         FROM dispatch_orders d
         JOIN dispatch_vehicles dv ON dv.dispatch_id = d.id
         JOIN vehicles v ON v.id = dv.vehicle_id
         WHERE d.status = 'approved' AND v.status = 'in_transit'
         GROUP BY d.destination_hub_id
       ),
       incoming_trp AS (
         SELECT t.destination_hub_id AS hub_id, count(t.id)::int AS cnt
         FROM trips t
         JOIN vehicles v ON v.id = t.vehicle_id
         WHERE t.ended_at IS NULL AND v.status = 'in_use'
         GROUP BY t.destination_hub_id
       )
       SELECT h.id, h.name, h.free_parking, h.free_chargers,
         COALESCE(s.available_vehicles, 0)::int AS available_vehicles,
         COALESCE(s.dispatchable_vehicles, 0)::int AS dispatchable_vehicles,
         COALESCE(s.stationed_vehicles, 0)::int AS stationed_vehicles,
         (COALESCE(idsp.cnt, 0) + COALESCE(itrp.cnt, 0))::int AS incoming_vehicles,
         (COALESCE(s.stationed_vehicles, 0) + COALESCE(idsp.cnt, 0) + COALESCE(itrp.cnt, 0))::int AS total_vehicles
       FROM hubs h
       LEFT JOIN stationed s ON s.hub_id = h.id
       LEFT JOIN incoming_dsp idsp ON idsp.hub_id = h.id
       LEFT JOIN incoming_trp itrp ON itrp.hub_id = h.id`,
    );
    const hubs = hubsResult.rows.map((h) => ({
      id: h.id,
      name: h.name,
      freeParking: h.free_parking,
      freeChargers: h.free_chargers,
      totalVehicles: h.total_vehicles,
      stationedVehicles: h.stationed_vehicles,
      incomingVehicles: h.incoming_vehicles,
      availableVehicles: h.available_vehicles,
      dispatchableVehicles: h.dispatchable_vehicles,
      utilization: calculateHubUtilization({
        totalVehicles: h.total_vehicles,
        freeParking: h.free_parking,
        freeChargers: h.free_chargers,
      }),
    }));

    const bestPlan = selectBestDispatchPlan(hubs);

    if (existingProposedRes.rowCount) {
      const existing = existingProposedRes.rows[0];
      const exSource = hubs.find((h) => h.id === existing.source_hub_id);
      const exDest = hubs.find((h) => h.id === existing.destination_hub_id);
      const existingInvalid = !exSource || !exDest
        || existing.quantity > exSource.dispatchableVehicles
        || existing.quantity > exDest.freeParking;
      const existingDripFeed = existing.quantity === 1 && bestPlan && bestPlan.quantity > 1;

      if ((existingInvalid || existingDripFeed) && bestPlan) {
        await client.query(
          `UPDATE dispatch_orders
           SET source_hub_id = $2, destination_hub_id = $3, quantity = $4
           WHERE id = $1 AND status = 'proposed'`,
          [existing.id, bestPlan.source.id, bestPlan.dest.id, bestPlan.quantity],
        );
        await client.query("COMMIT");
        return existing.id;
      }
      if (existingInvalid && !bestPlan) {
        await client.query(
          `UPDATE dispatch_orders
           SET status = 'cancelled', rejection_reason = 'Tự động hủy do trạng thái tồn kho tại Hub đã thay đổi'
           WHERE id = $1 AND status = 'proposed'`,
          [existing.id],
        );
      }
      await client.query("COMMIT");
      return null;
    }

    if (!bestPlan) {
      await client.query("COMMIT");
      return null;
    }
    const { source, dest, quantity } = bestPlan;
    const operator = await client.query(
      "SELECT id FROM users WHERE role = 'operator' ORDER BY created_at LIMIT 1",
    );
    if (!operator.rowCount) {
      await client.query("COMMIT");
      return null;
    }
    const code = transactionCode("DSP");
    const inserted = await client.query(
      `INSERT INTO dispatch_orders
         (dispatch_code, source_hub_id, destination_hub_id, quantity, status, created_by)
       VALUES ($1, $2, $3, $4, 'proposed', $5)
       RETURNING id`,
      [code, source.id, dest.id, quantity, operator.rows[0].id],
    );
    await client.query("COMMIT");
    return inserted.rows[0].id;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function listDispatches() {
  await autoProposeDispatches().catch(() => { });
  const result = await pool.query(
    `SELECT d.id, d.dispatch_code, d.source_hub_id, d.destination_hub_id,
       source.name AS source_name, destination.name AS destination_name,
       d.quantity, d.status, d.created_at, d.completed_at, d.rejection_reason,
       count(dv.vehicle_id)::int AS assigned_count
     FROM dispatch_orders d
     JOIN hubs source ON source.id = d.source_hub_id
     JOIN hubs destination ON destination.id = d.destination_hub_id
     LEFT JOIN dispatch_vehicles dv ON dv.dispatch_id = d.id
     GROUP BY d.id, source.name, destination.name
     ORDER BY d.created_at DESC LIMIT 20`,
  );
  return result.rows.map((row) => ({
    id: row.id,
    code: row.dispatch_code,
    sourceHubId: row.source_hub_id,
    destinationHubId: row.destination_hub_id,
    sourceName: row.source_name,
    destinationName: row.destination_name,
    quantity: row.quantity,
    status: row.status,
    rejectionReason: row.rejection_reason || null,
    createdAt: new Date(row.created_at).getTime(),
    completedAt: row.completed_at ? new Date(row.completed_at).getTime() : null,
    assignedCount: row.assigned_count,
  }));
}

export async function createDispatch(operatorId, { sourceHubId, destinationHubId, quantity, autoApprove = true }) {
  if (typeof sourceHubId !== "string" || typeof destinationHubId !== "string"
    || sourceHubId === destinationHubId || !Number.isInteger(quantity) || quantity < 1 || quantity > 34) {
    const error = new Error("Thông tin điều phối không hợp lệ.");
    error.status = 400;
    throw error;
  }
  const code = transactionCode("DSP");
  const result = await pool.query(
    `INSERT INTO dispatch_orders
       (dispatch_code, source_hub_id, destination_hub_id, quantity, created_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [code, sourceHubId, destinationHubId, quantity, operatorId],
  );
  if (!autoApprove) {
    return (await listDispatches()).find((dispatch) => dispatch.id === result.rows[0].id);
  }
  try {
    return await approveDispatch(result.rows[0].id, operatorId);
  } catch (error) {
    await pool.query("DELETE FROM dispatch_orders WHERE id = $1 AND status = 'proposed'", [result.rows[0].id]);
    throw error;
  }
}

export async function rejectDispatch(dispatchId, operatorId, reason = "Operator từ chối đề xuất điều phối") {
  const result = await pool.query(
    `UPDATE dispatch_orders
     SET status = 'cancelled', rejection_reason = $2
     WHERE id = $1 AND status = 'proposed'
     RETURNING id`,
    [dispatchId, reason],
  );
  if (!result.rowCount) {
    const error = new Error("Không tìm thấy đề xuất điều phối đang chờ duyệt.");
    error.status = 404;
    throw error;
  }
  return (await listDispatches()).find((dispatch) => dispatch.id === dispatchId);
}

export async function approveDispatch(dispatchId, operatorId) {
  const client = await pool.connect();
  let sourceHubForMqtt = null;
  let destHubForMqtt = null;
  let vehicleIdsForMqtt = [];
  let sourceHubId = null;
  let destinationHubId = null;
  try {
    await client.query("BEGIN");
    const order = await client.query(
      "SELECT * FROM dispatch_orders WHERE id = $1 FOR UPDATE",
      [dispatchId],
    );
    if (!order.rowCount) {
      const error = new Error("Không tìm thấy lệnh điều phối.");
      error.status = 404;
      throw error;
    }
    const dispatch = order.rows[0];
    sourceHubId = dispatch.source_hub_id;
    destinationHubId = dispatch.destination_hub_id;
    if (dispatch.status !== "proposed") {
      const error = new Error("Lệnh điều phối này đã được xử lý.");
      error.status = 409;
      throw error;
    }
    // Khóa các Hub theo thứ tự ID tăng dần để ngăn ngừa hoàn toàn Deadlock (khóa chéo)
    const hubIds = [dispatch.source_hub_id, dispatch.destination_hub_id].sort();
    const lockedHubs = await client.query(
      "SELECT id, name, latitude, longitude, free_parking FROM hubs WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE",
      [hubIds],
    );
    const destHub = lockedHubs.rows.find((h) => h.id === dispatch.destination_hub_id);
    const sourceHub = lockedHubs.rows.find((h) => h.id === dispatch.source_hub_id);
    sourceHubForMqtt = sourceHub;
    destHubForMqtt = destHub;
    if (!destHub || destHub.free_parking < dispatch.quantity) {
      const remaining = destHub?.free_parking ?? 0;
      const error = new Error(`Hub đích chỉ còn ${remaining} chỗ đỗ trống, không đủ để giữ cho ${dispatch.quantity} xe.`);
      error.status = 409;
      throw error;
    }
    const vehicles = await client.query(
      `SELECT id FROM vehicles WHERE hub_id = $1 AND status = 'ready' AND battery >= 20
       ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED`,
      [dispatch.source_hub_id, dispatch.quantity],
    );
    if (vehicles.rowCount < dispatch.quantity) {
      const error = new Error("Hub nguồn không còn đủ xe sẵn sàng để điều phối.");
      error.status = 409;
      throw error;
    }
    vehicleIdsForMqtt = vehicles.rows.map((v) => v.id);
    for (const vehicle of vehicles.rows) {
      await client.query("UPDATE vehicles SET status = 'in_transit' WHERE id = $1", [vehicle.id]);
      await client.query(
        "INSERT INTO dispatch_vehicles (dispatch_id, vehicle_id) VALUES ($1, $2)",
        [dispatchId, vehicle.id],
      );
    }
    // Khóa chỗ tại Hub đích và giải phóng chỗ tại Hub nguồn khi xe xuất phát (UC05 bước 6–9)
    await client.query(
      "UPDATE hubs SET free_parking = free_parking - $2 WHERE id = $1",
      [dispatch.destination_hub_id, dispatch.quantity],
    );
    await client.query(
      "UPDATE hubs SET free_parking = free_parking + $2 WHERE id = $1",
      [dispatch.source_hub_id, dispatch.quantity],
    );
    await client.query(
      `UPDATE dispatch_orders
       SET status = 'approved', approved_by = $2, destination_slots_held = $3
       WHERE id = $1`,
      [dispatchId, operatorId, dispatch.quantity],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  // Bắn tin MQTT cho Simulator để giả lập di chuyển xe trên đường theo OpenStreetMap
  if (sourceHubForMqtt && destHubForMqtt && vehicleIdsForMqtt.length > 0) {
    const originPoint = { latitude: Number(sourceHubForMqtt.latitude), longitude: Number(sourceHubForMqtt.longitude) };
    const destPoint = { latitude: Number(destHubForMqtt.latitude), longitude: Number(destHubForMqtt.longitude) };
    const roadRoute = shortestRoadPath(originPoint, destPoint);
    const waypoints = roadRoute?.geometry && roadRoute.geometry.length > 1
      ? roadRoute.geometry
      : [originPoint, destPoint];

    publishMqtt("hubly/dispatch/start", {
      dispatchId,
      vehicleIds: vehicleIdsForMqtt,
      sourceHubId,
      destinationHubId,
      waypoints,
      distanceKm: roadRoute?.distanceKm || 1.2,
      durationMs: 50_000, // Giãn thời gian di chuyển ra 50s cho xe chạy từ tốn, thực tế
    }).catch((err) => {
      process.stderr.write(`Failed to publish dispatch start command: ${err.message}\n`);
    });
  }

  return (await listDispatches()).find((dispatch) => dispatch.id === dispatchId);
}

export async function completeDispatch(dispatchId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const order = await client.query(
      `SELECT d.id, d.status, d.destination_hub_id, d.destination_slots_held, h.latitude, h.longitude
       FROM dispatch_orders d JOIN hubs h ON h.id = d.destination_hub_id
       WHERE d.id = $1 FOR UPDATE OF d`,
      [dispatchId],
    );
    if (!order.rowCount) {
      const error = new Error("Không tìm thấy lệnh điều phối.");
      error.status = 404;
      throw error;
    }
    if (order.rows[0].status !== "approved") {
      const error = new Error("Lệnh này chưa được phê duyệt hoặc đã hoàn tất.");
      error.status = 409;
      throw error;
    }
    const details = order.rows[0];
    const updated = await client.query(
      `UPDATE vehicles v SET hub_id = $2, latitude = $3, longitude = $4,
         status = CASE WHEN v.battery < 20 THEN 'low_battery' ELSE 'ready' END,
         updated_at = now()
       FROM dispatch_vehicles dv
       WHERE dv.dispatch_id = $1 AND dv.vehicle_id = v.id AND v.status = 'in_transit'
       RETURNING v.id`,
      [dispatchId, details.destination_hub_id, details.latitude, details.longitude],
    );
    const arrivedCount = updated.rowCount;
    // Hoàn trả lại ô đỗ đã giữ trước tại Hub đích cho những xe gặp sự cố/không về tới nơi
    const unarrivedSlots = Math.max(0, details.destination_slots_held - arrivedCount);
    if (unarrivedSlots > 0) {
      await client.query(
        "UPDATE hubs SET free_parking = free_parking + $2 WHERE id = $1",
        [details.destination_hub_id, unarrivedSlots],
      );
    }
    await client.query(
      "UPDATE dispatch_orders SET status = 'completed', completed_at = now(), destination_slots_held = 0 WHERE id = $1",
      [dispatchId],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  return (await listDispatches()).find((dispatch) => dispatch.id === dispatchId);
}

export async function listOperatorVehicles() {
  const result = await pool.query(
    `SELECT v.id, v.hub_id, h.name AS hub_name, v.latitude, v.longitude,
            v.battery, v.battery_capacity_kwh, v.status, v.updated_at,
            active_dsp.dispatch_code, dest_h.name AS destination_hub_name
     FROM vehicles v
     LEFT JOIN hubs h ON h.id = v.hub_id
     LEFT JOIN (
       SELECT DISTINCT ON (dv.vehicle_id) dv.vehicle_id, d.dispatch_code, d.destination_hub_id
       FROM dispatch_vehicles dv
       JOIN dispatch_orders d ON d.id = dv.dispatch_id AND d.status = 'approved'
       ORDER BY dv.vehicle_id, d.created_at DESC
     ) active_dsp ON active_dsp.vehicle_id = v.id
     LEFT JOIN hubs dest_h ON dest_h.id = active_dsp.destination_hub_id
     ORDER BY v.id`,
  );
  return result.rows.map((r) => ({
    id: r.id,
    hubId: r.hub_id,
    hubName: r.hub_name || "Ngoài trạm",
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    battery: Number(r.battery),
    batteryCapacityKwh: Number(r.battery_capacity_kwh),
    status: r.status,
    updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : Date.now(),
    dispatchCode: r.dispatch_code || null,
    destinationHubName: r.destination_hub_name || null,
  }));
}


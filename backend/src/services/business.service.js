import { randomInt } from "node:crypto";
import { pool } from "../db/pool.js";
import { haversineKm, nearestHubs, roadDistanceOrFallback, shortestRoadPath } from "./routing.service.js";
import { publishMqtt } from "../iot/mqtt.transport.js";
import {
  activateTripCharging,
  ensureFleetVehicleCharging,
  listOwnedVehicles,
  listStudentChargingSessions,
  queueTripCharging,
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

export function calculateHubUtilization({ totalVehicles = 0, freeParking = 0, totalParkingSlots = 0 }) {
  const vehicles = Math.max(0, Number(totalVehicles) || 0);
  const parking = Math.max(0, Number(freeParking) || 0);
  const explicitSlots = Math.max(0, Number(totalParkingSlots) || 0);
  const totalSlots = explicitSlots > 0 ? explicitSlots : (vehicles + parking);
  if (totalSlots <= 0) return 0;
  return Math.min(100, Math.round((vehicles / totalSlots) * 100));
}

export function calculateBalancedDispatch(sourceHub, destinationHub, options = {}) {
  const allowPreventive = Boolean(options.allowPreventive);
  const sourceVehicles = Math.max(0, Number(sourceHub.totalVehicles) || 0);
  const sourceParking = Math.max(0, Number(sourceHub.freeParking) || 0);
  const sourceUnheldPersonal = Math.max(0, Number(sourceHub.unheldIncomingPersonal) || 0);
  const effectiveSourceParking = Math.max(0, sourceParking - sourceUnheldPersonal);
  const baseSourceSlots = Math.max(
    0,
    Number(sourceHub.totalParkingSlots ?? sourceHub.totalSlots) || 0,
  ) || (sourceVehicles + effectiveSourceParking);

  const destVehicles = Math.max(0, Number(destinationHub.totalVehicles) || 0);
  const destParking = Math.max(0, Number(destinationHub.freeParking) || 0);
  const destUnheldPersonal = Math.max(0, Number(destinationHub.unheldIncomingPersonal) || 0);
  const effectiveDestParking = Math.max(0, destParking - destUnheldPersonal);
  const effectiveDestSlots = Math.max(
    0,
    Number(destinationHub.totalParkingSlots ?? destinationHub.totalSlots) || 0,
  ) || (destVehicles + effectiveDestParking);

  if (baseSourceSlots <= 0 || effectiveDestSlots <= 0) return 0;

  const postSourcePct = (q) => Math.min(
    100,
    Math.max(0, Math.round(((sourceVehicles - q) / baseSourceSlots) * 100)),
  );
  const postDestPct = (q) => Math.min(
    100,
    Math.max(0, Math.round(((destVehicles + q) / effectiveDestSlots) * 100)),
  );

  const sourcePct = postSourcePct(0);
  const destPct = postDestPct(0);
  const sourceIsRed = sourcePct > 80;
  const destIsAmber = destPct < 20;

  if (!sourceIsRed && !destIsAmber && !allowPreventive) return 0;
  if (!sourceIsRed && !destIsAmber && (sourcePct - destPct) < 20) return 0;

  const rawAvailAtSource = Math.max(
    0,
    Number(sourceHub.dispatchableVehicles ?? sourceHub.availableVehicles ?? Math.max(0, sourceVehicles - 1)) || 0,
  );
  const totalSharedAtSource = Math.max(
    0,
    Number(sourceHub.totalSharedVehicles ?? sourceHub.totalSharedBikes ?? sourceVehicles) || 0,
  );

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

  let availableAtSource = rawAvailAtSource;
  if (totalSharedAtSource < sourceVehicles && rawAvailAtSource > 0) {
    const minKeepShared = totalSharedAtSource >= 3 ? 2 : (totalSharedAtSource >= 2 ? 1 : 0);
    const nonDispatchableShared = Math.max(0, totalSharedAtSource - rawAvailAtSource);
    const preferredMax = Math.max(0, rawAvailAtSource - Math.max(0, minKeepShared - nonDispatchableShared));
    if (preferredMax >= minToClearAlert || !sourceIsRed) {
      availableAtSource = preferredMax;
    }
  }

  const physicalMax = Math.min(34, availableAtSource, effectiveDestParking);
  if (physicalMax < 1) return 0;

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

      const sEffParking = Math.max(0, (source.freeParking ?? 0) - (source.unheldIncomingPersonal ?? 0));
      const sourceSlotsAfter = Math.max(
        0,
        Number(source.totalParkingSlots ?? source.totalSlots) || 0,
      ) || (source.totalVehicles + sEffParking);
      const dEffParking = Math.max(0, (dest.freeParking ?? 0) - (dest.unheldIncomingPersonal ?? 0));
      const destSlotsAfter = Math.max(
        0,
        Number(dest.totalParkingSlots ?? dest.totalSlots) || 0,
      ) || (dest.totalVehicles + dEffParking);

      const afterSourcePct = sourceSlotsAfter > 0
        ? Math.min(100, Math.max(0, Math.round(((source.totalVehicles - quantity) / sourceSlotsAfter) * 100)))
        : 0;
      const afterDestPct = destSlotsAfter > 0
        ? Math.min(100, Math.max(0, Math.round(((dest.totalVehicles + quantity) / destSlotsAfter) * 100)))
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

export async function findChargingRecommendation(location, { preferredHubId = null } = {}) {
  if (location.latitude === null || location.longitude === null) {
    return { hub: null, route: null, reason: "vehicle-location-unavailable" };
  }
  const result = preferredHubId
    ? await pool.query(
      `SELECT id, name, area, latitude, longitude, free_chargers
       FROM hubs WHERE id = $1 OR free_chargers > 0`,
      [preferredHubId],
    )
    : await pool.query(
      `SELECT id, name, area, latitude, longitude, free_chargers
       FROM hubs WHERE free_chargers > 0`,
    );
  let nearest = null;
  if (preferredHubId) {
    const explicit = result.rows.find((h) => h.id === preferredHubId);
    if (explicit) {
      const roadInfo = roadDistanceOrFallback(location, explicit);
      nearest = {
        ...explicit,
        distanceKm: roadInfo.distanceKm,
        distanceSource: roadInfo.distanceSource,
        roadRoute: roadInfo.route,
      };
    }
  }
  if (!nearest) {
    nearest = nearestHubs(location, result.rows, "charging")[0];
  }
  if (!nearest) return { hub: null, route: null, reason: "no-available-chargers" };

  const destination = {
    latitude: Number(nearest.latitude),
    longitude: Number(nearest.longitude),
  };
  const route = nearest.roadRoute ?? shortestRoadPath(location, destination);
  return {
    hub: {
      id: nearest.id,
      name: nearest.name,
      area: nearest.area,
      freeChargers: nearest.free_chargers,
      distanceKm: route?.distanceKm ?? nearest.distanceKm,
      distanceSource: route ? "Dijkstra" : (nearest.distanceSource || "Haversine"),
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

  const chargingRecommendation = currentTrip && (currentTrip.battery < 20 || currentTrip.charging_requested)
    ? await findChargingRecommendation(
      {
        latitude: currentTrip.latitude === null ? null : Number(currentTrip.latitude),
        longitude: currentTrip.longitude === null ? null : Number(currentTrip.longitude),
      },
      {
        preferredHubId: currentTrip.charging_requested ? currentTrip.destination_hub_id : null,
      },
    )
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

    if (startHub.rowCount) {
      await client.query(
        `UPDATE vehicles
         SET status = 'in_use',
             latitude = $2,
             longitude = $3,
             updated_at = now()
         WHERE id = $1`,
        [vehicle.rows[0].id, startHub.rows[0].latitude, startHub.rows[0].longitude],
      );
    } else {
      await client.query("UPDATE vehicles SET status = 'in_use', updated_at = now() WHERE id = $1", [vehicle.rows[0].id]);
    }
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
         v.battery, v.battery_capacity_kwh, v.status AS vehicle_status,
         h.latitude, h.longitude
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
    const isMaintenance = activeTrip.vehicle_status === "maintenance";
    const isLate = !isMaintenance && elapsedMinutes > Math.max(MAX_HOLD_MINUTES, activeTrip.expected_duration_minutes);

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
      const chargerHeldInc = isMaintenance
        ? await client.query(
          `SELECT 1 FROM incidents
           WHERE vehicle_id = $1 AND status <> 'resolved'
             AND emergency_slot_held = true AND emergency_slot_kind = 'charger'
           LIMIT 1`,
          [activeTrip.vehicle_id],
        )
        : { rowCount: 0 };
      if (!chargerHeldInc.rowCount) {
        await client.query(
          "UPDATE hubs SET free_parking = GREATEST(0, free_parking - 1) WHERE id = $1",
          [activeTrip.destination_hub_id],
        );
      }
    }
    if (isLate) {
      trustDelta = -LATE_TRIP_PENALTY;
      await client.query(
        "UPDATE users SET trust_score = GREATEST(0, trust_score - $2) WHERE id = $1",
        [userId, LATE_TRIP_PENALTY],
      );
    } else if (!isMaintenance) {
      await client.query("UPDATE users SET trust_score = LEAST(100, trust_score + 2) WHERE id = $1", [userId]);
    } else {
      trustDelta = 0;
    }
    await activateTripCharging(client, tripId);
    if (!isMaintenance && Number(activeTrip.battery) < 20) {
      await ensureFleetVehicleCharging(client, {
        hubId: activeTrip.destination_hub_id,
        vehicleId: activeTrip.vehicle_id,
        battery: activeTrip.battery,
        capacity: activeTrip.battery_capacity_kwh,
        urgent: true,
      });
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  await scheduleChargingQueues();
  await promoteReservationQueues();
  await autoProposeDispatches({ rebalanceAfterChange: true }).catch(() => {});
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

async function selectBestHubForEmergencyOrCharge(client, location, { preferChargers = false, preferredHubId = null } = {}) {
  const allHubs = await client.query(
    `SELECT id, name, latitude, longitude, free_parking, free_chargers
     FROM hubs ORDER BY id FOR UPDATE`,
  );
  if (!allHubs.rowCount) return null;
  if (preferredHubId) {
    const explicit = allHubs.rows.find((h) => h.id === preferredHubId);
    if (explicit) return explicit;
  }
  const hasGps = location && location.latitude !== null && location.longitude !== null
    && Number.isFinite(Number(location.latitude)) && Number.isFinite(Number(location.longitude));
  const origin = hasGps
    ? { latitude: Number(location.latitude), longitude: Number(location.longitude) }
    : null;

  const withDistance = allHubs.rows.map((hub) => {
    const roadInfo = origin
      ? roadDistanceOrFallback(origin, { latitude: Number(hub.latitude), longitude: Number(hub.longitude) })
      : { distanceKm: 999, route: null };
    return {
      ...hub,
      hasRoadRoute: Boolean(roadInfo.route),
      distanceKm: roadInfo.distanceKm,
    };
  });

  if (preferChargers) {
    const withChargers = withDistance.filter((h) => h.free_chargers > 0);
    const poolHubs = withChargers.length ? withChargers : withDistance;
    return poolHubs.sort((a, b) => (
      Number(b.hasRoadRoute) - Number(a.hasRoadRoute)
      || a.distanceKm - b.distanceKm
      || b.free_chargers - a.free_chargers
      || a.id.localeCompare(b.id)
    ))[0];
  }

  const withSlots = withDistance.filter((h) => h.free_parking > 0 || h.free_chargers > 0);
  const poolHubs = withSlots.length ? withSlots : withDistance;
  return poolHubs.sort((a, b) => (
    Number(b.hasRoadRoute) - Number(a.hasRoadRoute)
    || a.distanceKm - b.distanceKm
    || b.free_parking - a.free_parking
    || a.id.localeCompare(b.id)
  ))[0];
}

export async function divertTripForCharging(tripId, {
  userId = null,
  currentBattery = null,
  preferredHubId = null,
  autoTriggered = false,
} = {}) {
  const client = await pool.connect();
  let responsePayload = null;
  try {
    await client.query("BEGIN");
    const tripRes = await client.query(
      `SELECT t.id, t.user_id, t.vehicle_id, t.start_hub_id, t.destination_hub_id,
              t.destination_parking_held, t.started_at, t.expected_duration_minutes,
              t.demo_low_battery, t.charging_requested,
              v.latitude, v.longitude, v.battery, v.battery_capacity_kwh
       FROM trips t
       JOIN vehicles v ON v.id = t.vehicle_id
       WHERE t.id = $1
         AND ($2::uuid IS NULL OR t.user_id = $2)
         AND t.ended_at IS NULL
       FOR UPDATE OF t, v`,
      [tripId, userId],
    );
    if (!tripRes.rowCount) {
      const error = new Error("Không tìm thấy chuyến đi đang hoạt động.");
      error.status = 404;
      throw error;
    }
    const row = tripRes.rows[0];
    const effectiveBattery = Number.isInteger(currentBattery)
      ? currentBattery
      : (row.demo_low_battery ? Math.min(18, Number(row.battery)) : Number(row.battery));

    if (row.charging_requested && !preferredHubId) {
      const error = new Error("Chuyến đi này đã được đăng ký chuyển hướng sạc khẩn cấp.");
      error.status = 409;
      throw error;
    }
    if (!autoTriggered && !preferredHubId && !row.demo_low_battery && effectiveBattery >= 20) {
      const error = new Error("Mức pin hiện tại chưa dưới ngưỡng 20% để yêu cầu sạc khẩn cấp.");
      error.status = 409;
      throw error;
    }

    const targetHub = await selectBestHubForEmergencyOrCharge(
      client,
      { latitude: row.latitude, longitude: row.longitude },
      { preferChargers: true, preferredHubId },
    );
    if (!targetHub) {
      const error = new Error("Không tìm thấy Hub sạc khả dụng.");
      error.status = 503;
      throw error;
    }

    let nextParkingHeld = Boolean(row.destination_parking_held);
    if (targetHub.id !== row.destination_hub_id) {
      // Giải phóng ngay ô đỗ đã khóa trước tại Hub đích cũ
      if (row.destination_parking_held && row.destination_hub_id) {
        await client.query(
          "UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1",
          [row.destination_hub_id],
        );
      }
      // Giữ chỗ tại Hub sạc mới để đảm bảo tỷ lệ lấp đầy & incoming_vehicles phản ánh chính xác
      if (targetHub.free_parking > 0) {
        await client.query(
          "UPDATE hubs SET free_parking = free_parking - 1 WHERE id = $1",
          [targetHub.id],
        );
        nextParkingHeld = true;
      } else {
        nextParkingHeld = false;
      }
    } else if (!nextParkingHeld && targetHub.free_parking > 0) {
      await client.query(
        "UPDATE hubs SET free_parking = free_parking - 1 WHERE id = $1",
        [targetHub.id],
      );
      nextParkingHeld = true;
    }

    // Cập nhật lại thời gian dự kiến của chuyến đi theo lộ trình mới tới Hub sạc (không phạt oan sinh viên)
    let nextExpectedMinutes = row.expected_duration_minutes;
    if (row.latitude !== null && row.longitude !== null) {
      const route = shortestRoadPath(
        { latitude: Number(row.latitude), longitude: Number(row.longitude) },
        { latitude: Number(targetHub.latitude), longitude: Number(targetHub.longitude) },
      );
      const distKm = route?.distanceKm ?? haversineKm(
        { latitude: Number(row.latitude), longitude: Number(row.longitude) },
        { latitude: Number(targetHub.latitude), longitude: Number(targetHub.longitude) },
      );
      const elapsedMin = Math.max(0, Math.ceil((Date.now() - new Date(row.started_at).getTime()) / 60_000));
      nextExpectedMinutes = Math.max(row.expected_duration_minutes, elapsedMin + estimateHoldMinutes(distKm));
    }

    await client.query(
      `UPDATE trips
       SET assigned_bay = CASE WHEN destination_hub_id = $2 THEN assigned_bay ELSE NULL END,
           destination_hub_id = $2,
           destination_parking_held = $3,
           charging_requested = true,
           expected_duration_minutes = $4
       WHERE id = $1`,
      [row.id, targetHub.id, nextParkingHeld, nextExpectedMinutes],
    );

    // Nếu đã có phiên sạc waiting_trip trước đó nhưng đổi sang Hub sạc mới thì cập nhật hub_id
    const existingCharge = await client.query(
      `UPDATE charging_sessions SET hub_id = $2, battery_current = $3
       WHERE vehicle_id = $1 AND status = 'waiting_trip'
       RETURNING id`,
      [row.vehicle_id, targetHub.id, effectiveBattery],
    );
    if (!existingCharge.rowCount) {
      await queueTripCharging(client, {
        userId: row.user_id,
        vehicleId: row.vehicle_id,
        hubId: targetHub.id,
        battery: effectiveBattery,
        capacity: row.battery_capacity_kwh,
      });
    }

    await client.query(
      `INSERT INTO incidents (incident_code, user_id, vehicle_id, hub_id, title, description, location, severity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'warning')`,
      [
        transactionCode("CHG"),
        row.user_id,
        row.vehicle_id,
        targetHub.id,
        `Chuyển hướng sạc cho ${row.vehicle_id}`,
        autoTriggered
          ? `Telemetry phát hiện pin yếu (${effectiveBattery}% < 20%) giữa đường: Tự động giải phóng chỗ đích cũ, giữ lịch sạc ưu tiên và chuyển hướng về ${targetHub.name}.`
          : `Đã giữ lịch sạc ưu tiên và chuyển hướng lộ trình xe ${row.vehicle_id} (pin ${effectiveBattery}%) về ${targetHub.name}.`,
        targetHub.name,
      ],
    );

    responsePayload = {
      message: `Đã giữ lịch sạc ưu tiên tại ${targetHub.name} và cập nhật đích đến chuyến đi.`,
      hubId: targetHub.id,
      hubName: targetHub.name,
      previousDestinationHubId: row.destination_hub_id,
      parkingHeldAtNewHub: nextParkingHeld,
    };
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  await promoteReservationQueues().catch(() => {});
  await autoProposeDispatches({ rebalanceAfterChange: true }).catch(() => {});
  return responsePayload;
}

export async function divertVehicleToCharge(vehicleId, {
  operatorId = null,
  targetHubId = null,
  autoTriggered = false,
} = {}) {
  // 1. Kiểm tra nếu xe đang trong chuyến đi của sinh viên (in_use)
  const activeTrip = await pool.query(
    "SELECT id FROM trips WHERE vehicle_id = $1 AND ended_at IS NULL LIMIT 1",
    [vehicleId],
  );
  if (activeTrip.rowCount) {
    return divertTripForCharging(activeTrip.rows[0].id, {
      preferredHubId: targetHubId,
      autoTriggered,
    });
  }

  const client = await pool.connect();
  let mqttReroutePayload = null;
  let resultInfo = null;
  try {
    await client.query("BEGIN");
    const vehRes = await client.query(
      `SELECT id, hub_id, latitude, longitude, battery, battery_capacity_kwh, status
       FROM vehicles WHERE id = $1 FOR UPDATE`,
      [vehicleId],
    );
    if (!vehRes.rowCount) {
      const error = new Error("Không tìm thấy phương tiện.");
      error.status = 404;
      throw error;
    }
    const v = vehRes.rows[0];

    // 2. Nếu xe đang trên đường điều phối (in_transit)
    if (v.status === "in_transit") {
      const dspRes = await client.query(
        `SELECT d.id, d.dispatch_code, d.source_hub_id, d.destination_hub_id,
                d.quantity, d.destination_slots_held, d.created_by, d.approved_by
         FROM dispatch_orders d
         JOIN dispatch_vehicles dv ON dv.dispatch_id = d.id
         WHERE dv.vehicle_id = $1 AND d.status = 'approved'
         ORDER BY d.created_at DESC LIMIT 1 FOR UPDATE OF d`,
        [vehicleId],
      );
      if (!dspRes.rowCount) {
        const error = new Error("Không tìm thấy lệnh điều phối đang chạy của phương tiện này.");
        error.status = 409;
        throw error;
      }
      const d = dspRes.rows[0];
      const targetHub = await selectBestHubForEmergencyOrCharge(
        client,
        { latitude: v.latitude, longitude: v.longitude },
        { preferChargers: true, preferredHubId: targetHubId },
      );
      if (!targetHub) {
        const error = new Error("Không tìm thấy Hub sạc phù hợp.");
        error.status = 503;
        throw error;
      }

      if (targetHub.id === d.destination_hub_id) {
        await client.query("COMMIT");
        return {
          message: `Xe ${vehicleId} đang trên lộ trình về ${targetHub.name} (đã là Hub sạc phù hợp nhất), sẽ tự động vào sạc ngay khi cập bến.`,
          vehicleId,
          hubId: targetHub.id,
          hubName: targetHub.name,
          diverted: false,
        };
      }

      // Giải phóng 1 ô đỗ đã giữ tại Hub đích cũ
      if (d.destination_slots_held > 0) {
        await client.query(
          "UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1",
          [d.destination_hub_id],
        );
        await client.query(
          "UPDATE dispatch_orders SET destination_slots_held = GREATEST(0, destination_slots_held - 1) WHERE id = $1",
          [d.id],
        );
      }

      // Tách xe khỏi lệnh điều phối cũ và kiểm tra nếu lệnh cũ hết xe in_transit
      await client.query(
        "DELETE FROM dispatch_vehicles WHERE dispatch_id = $1 AND vehicle_id = $2",
        [d.id, vehicleId],
      );
      const remRes = await client.query(
        `SELECT count(*)::int AS total_assigned,
                count(*) FILTER (WHERE veh.status = 'in_transit')::int AS remaining_transit
         FROM dispatch_vehicles dv
         JOIN vehicles veh ON veh.id = dv.vehicle_id
         WHERE dv.dispatch_id = $1`,
        [d.id],
      );
      const totalAssigned = remRes.rows[0]?.total_assigned ?? 0;
      const remainingTransit = remRes.rows[0]?.remaining_transit ?? 0;
      if (totalAssigned === 0) {
        await client.query(
          `UPDATE dispatch_orders
           SET status = 'cancelled', completed_at = now(), destination_slots_held = 0,
               rejection_reason = $2
           WHERE id = $1`,
          [d.id, `Chuyển hướng sạc giữa đường sang ${targetHub.name}`],
        );
      } else {
        await client.query(
          "UPDATE dispatch_orders SET quantity = GREATEST(1, $2) WHERE id = $1",
          [d.id, totalAssigned],
        );
        if (remainingTransit === 0) {
          await client.query(
            "UPDATE dispatch_orders SET status = 'completed', completed_at = now(), destination_slots_held = 0 WHERE id = $1",
            [d.id],
          );
        }
      }

      // Khóa 1 ô tại Hub sạc mới và tạo lệnh điều chuyển chuyển hướng 1 xe tới Hub sạc
      let newSlotHeld = 0;
      if (targetHub.free_parking > 0) {
        await client.query("UPDATE hubs SET free_parking = free_parking - 1 WHERE id = $1", [targetHub.id]);
        newSlotHeld = 1;
      }
      const actorId = operatorId || d.approved_by || d.created_by;
      const divertCode = transactionCode("CHG");
      const newSourceHubId = d.source_hub_id === targetHub.id ? d.destination_hub_id : d.source_hub_id;
      const newOrderRes = await client.query(
        `INSERT INTO dispatch_orders
           (dispatch_code, source_hub_id, destination_hub_id, quantity, destination_slots_held, status, created_by, approved_by)
         VALUES ($1, $2, $3, 1, $4, 'approved', $5, $5)
         RETURNING id`,
        [divertCode, newSourceHubId, targetHub.id, newSlotHeld, actorId],
      );
      const newDispatchId = newOrderRes.rows[0].id;
      await client.query(
        "INSERT INTO dispatch_vehicles (dispatch_id, vehicle_id) VALUES ($1, $2)",
        [newDispatchId, vehicleId],
      );

      await client.query(
        `INSERT INTO incidents (incident_code, user_id, vehicle_id, hub_id, title, description, location, severity)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'warning')`,
        [
          transactionCode("CHG"),
          actorId,
          vehicleId,
          targetHub.id,
          `Chuyển hướng sạc giữa đường · ${vehicleId}`,
          `Xe điều phối ${vehicleId} (pin ${v.battery}%) được chuyển hướng giữa chừng sang ${targetHub.name} để sạc pin (đã hoàn trả chỗ đỗ tại Hub đích cũ).`,
          targetHub.name,
        ],
      );

      const originPoint = { latitude: Number(v.latitude), longitude: Number(v.longitude) };
      const destPoint = { latitude: Number(targetHub.latitude), longitude: Number(targetHub.longitude) };
      const roadRoute = shortestRoadPath(originPoint, destPoint);
      const waypoints = roadRoute?.geometry && roadRoute.geometry.length > 1
        ? roadRoute.geometry
        : [originPoint, destPoint];
      const distKm = roadRoute?.distanceKm || haversineKm(originPoint, destPoint) || 0.6;
      mqttReroutePayload = {
        action: "reroute",
        oldDispatchId: d.id,
        newDispatchId,
        vehicleId,
        sourceHubId: newSourceHubId,
        destinationHubId: targetHub.id,
        waypoints,
        distanceKm: distKm,
        durationMs: Math.round(Math.max(15_000, Math.min(45_000, distKm * 25_000))),
      };
      resultInfo = {
        message: `Đã chuyển hướng xe ${vehicleId} về ${targetHub.name} để sạc và cập nhật lại chỗ đỗ các Hub.`,
        vehicleId,
        hubId: targetHub.id,
        hubName: targetHub.name,
        previousDestinationHubId: d.destination_hub_id,
        newDispatchId,
        diverted: true,
      };
      await client.query("COMMIT");
    } else if (v.hub_id) {
      // 3. Nếu xe đang đỗ tại Hub (ready / low_battery): đưa thẳng vào hàng đợi sạc thông minh tại Hub đó
      if (v.status === "ready" && Number(v.battery) < 20) {
        await client.query("UPDATE vehicles SET status = 'low_battery', updated_at = now() WHERE id = $1", [vehicleId]);
      }
      const sessionId = await ensureFleetVehicleCharging(client, {
        hubId: v.hub_id,
        vehicleId,
        battery: v.battery,
        capacity: v.battery_capacity_kwh,
        urgent: Number(v.battery) < 20,
      });
      await client.query("COMMIT");
      await scheduleChargingQueues();
      await autoProposeDispatches({ rebalanceAfterChange: true }).catch(() => {});
      return {
        message: `Đã đưa xe ${vehicleId} vào hàng đợi sạc thông minh tại Hub ${v.hub_id}.`,
        vehicleId,
        hubId: v.hub_id,
        sessionId,
        diverted: false,
      };
    } else {
      const error = new Error("Phương tiện đang dừng bảo trì ngoài trạm, cần thu hồi về Hub trước khi sạc.");
      error.status = 409;
      throw error;
    }
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (mqttReroutePayload) {
    publishMqtt("hubly/dispatch/vehicle-update", mqttReroutePayload).catch((err) => {
      process.stderr.write(`Failed to publish dispatch reroute command: ${err.message}\n`);
    });
  }
  await promoteReservationQueues().catch(() => {});
  await autoProposeDispatches({ rebalanceAfterChange: true }).catch(() => {});
  return resultInfo;
}

export async function createIncident(userId, input = "") {
  const description = typeof input === "string" ? input : input?.description || "";
  const breakdownType = typeof input === "object" ? input?.breakdownType || "midroute" : "midroute";
  const requestedVehicleId = typeof input === "object" && input?.vehicleId ? String(input.vehicleId) : null;
  const isOutOfBattery = Boolean(typeof input === "object" && input?.isOutOfBattery);

  const client = await pool.connect();
  let mqttVehicleUpdate = null;
  let createdRow = null;
  try {
    await client.query("BEGIN");

    // 1. Xác định chuyến đi đang chạy (theo userId hoặc theo requestedVehicleId)
    const trip = await client.query(
      `SELECT t.id, t.user_id, t.vehicle_id, t.destination_hub_id, t.destination_parking_held,
         start_hub.name AS start_name, destination_hub.name AS destination_name,
         v.latitude, v.longitude, v.battery
       FROM trips t
       JOIN hubs start_hub ON start_hub.id = t.start_hub_id
       JOIN hubs destination_hub ON destination_hub.id = t.destination_hub_id
       JOIN vehicles v ON v.id = t.vehicle_id
       WHERE t.ended_at IS NULL
         AND ($1::text IS NOT NULL AND t.vehicle_id = $1 OR ($1::text IS NULL AND t.user_id = $2))
       ORDER BY t.started_at DESC LIMIT 1
       FOR UPDATE OF t, v`,
      [requestedVehicleId, userId],
    );

    let effectiveUserId = userId;
    let vehicleId = requestedVehicleId;
    let emergencyHubId = null;
    let emergencyHubName = null;
    let emergencySlotHeld = false;
    let emergencySlotKind = null;
    let location = "Báo cáo từ ứng dụng sinh viên";
    let title = "Báo sự cố tại Hub";
    let finalDescription = description;

    if (trip.rowCount) {
      const activeTrip = trip.rows[0];
      vehicleId = activeTrip.vehicle_id;
      effectiveUserId = effectiveUserId || activeTrip.user_id;

      // Hủy phiên sạc waiting_trip nếu chuyến đi bị sự cố hỏng xe / hết pin giữa đường
      await client.query(
        "UPDATE charging_sessions SET status = 'cancelled' WHERE vehicle_id = $1 AND status = 'waiting_trip'",
        [vehicleId],
      );

      if (breakdownType === "midroute" || isOutOfBattery) {
        // Hỏng hoặc hết pin 0% giữa đường: giải phóng ô giữ trước tại Hub đích, gỡ hub_id (Ngoài trạm) để không làm lệch tải Hub nguồn
        if (activeTrip.destination_parking_held && activeTrip.destination_hub_id) {
          await client.query(
            "UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1",
            [activeTrip.destination_hub_id],
          );
        }
        await client.query(
          `UPDATE vehicles
           SET status = 'maintenance',
               hub_id = NULL,
               battery = CASE WHEN $2 THEN 0 ELSE battery END,
               updated_at = now()
           WHERE id = $1`,
          [vehicleId, isOutOfBattery],
        );
        await client.query(
          "UPDATE trips SET ended_at = now(), destination_parking_held = false WHERE id = $1",
          [activeTrip.id],
        );
        title = isOutOfBattery
          ? `Xe ${vehicleId} cạn pin 0% giữa đường`
          : `Báo hỏng xe giữa đường ${vehicleId}`;
        location = `${isOutOfBattery ? "Cạn pin" : "Hỏng"} trên tuyến: ${activeTrip.start_name} → ${activeTrip.destination_name} · ${vehicleId}`;
        finalDescription = isOutOfBattery
          ? `Phương tiện cạn sạch pin (0%) trên đường, đã giải phóng ô đỗ giữ trước tại ${activeTrip.destination_name} và chờ đội vận hành thu hồi (không trừ điểm uy tín).`
          : `Phương tiện gặp sự cố dừng an toàn trên đường chờ xe cứu hộ thu hồi (đã giải phóng chỗ đỗ giữ trước tại ${activeTrip.destination_name}, không trừ điểm uy tín sinh viên).${description ? ` Ghi chú: ${description}` : ""}`;
      } else {
        // Báo hỏng đưa xe về Hub gần nhất và khóa 1 ô khẩn cấp
        title = `Báo sự cố phương tiện ${vehicleId}`;
        const nearestHub = await selectBestHubForEmergencyOrCharge(
          client,
          { latitude: activeTrip.latitude, longitude: activeTrip.longitude },
          { preferChargers: false },
        );
        if (nearestHub) {
          emergencyHubId = nearestHub.id;
          emergencyHubName = nearestHub.name;

          if (nearestHub.free_parking > 0) {
            await client.query("UPDATE hubs SET free_parking = free_parking - 1 WHERE id = $1", [nearestHub.id]);
            emergencySlotHeld = true;
            emergencySlotKind = "parking";
          } else if (nearestHub.free_chargers > 0) {
            await client.query("UPDATE hubs SET free_chargers = free_chargers - 1 WHERE id = $1", [nearestHub.id]);
            emergencySlotHeld = true;
            emergencySlotKind = "charger";
          }

          if (activeTrip.destination_parking_held && activeTrip.destination_hub_id) {
            await client.query(
              "UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1",
              [activeTrip.destination_hub_id],
            );
          }
          await client.query(
            `UPDATE trips
             SET assigned_bay = CASE WHEN destination_hub_id = $2 THEN assigned_bay ELSE NULL END,
                 destination_hub_id = $2,
                 destination_parking_held = $3
             WHERE id = $1`,
            [activeTrip.id, nearestHub.id, emergencySlotKind === "parking"],
          );
        }

        // Đặt hub_id = NULL khi xe đang trên đường dắt về trạm để không bị tính nhầm vào Hub xuất phát
        await client.query(
          "UPDATE vehicles SET status = 'maintenance', hub_id = NULL, updated_at = now() WHERE id = $1",
          [vehicleId],
        );

        location = emergencyHubName
          ? `${activeTrip.start_name} → Khẩn cấp về ${emergencyHubName} · ${vehicleId}`
          : `${activeTrip.start_name} → ${activeTrip.destination_name} · ${vehicleId}`;
        const prefix = emergencyHubName
          ? `Đã tạm khóa 1 chỗ khẩn cấp tại ${emergencyHubName}, hoàn trả chỗ tại ${activeTrip.destination_name} và điều hướng xe ${vehicleId} về trạm chờ kỹ thuật viên.`
          : `Tất cả Hub lân cận đều đã kín chỗ, cần điều động kỹ thuật viên cứu hộ lưu động cho xe ${vehicleId}.`;
        finalDescription = description ? `${prefix} Ghi chú: ${description}` : prefix;
      }
    } else if (vehicleId) {
      // 2. Xử lý phương tiện không thuộc trip đang mở (đang điều phối in_transit hoặc đang đỗ tại Hub)
      const vehRes = await client.query(
        `SELECT v.id, v.hub_id, v.latitude, v.longitude, v.battery, v.status, h.name AS hub_name
         FROM vehicles v
         LEFT JOIN hubs h ON h.id = v.hub_id
         WHERE v.id = $1 FOR UPDATE OF v`,
        [vehicleId],
      );
      if (!vehRes.rowCount) {
        const error = new Error("Không tìm thấy phương tiện.");
        error.status = 404;
        throw error;
      }
      const veh = vehRes.rows[0];

      if (veh.status === "in_transit") {
        // Phương tiện đang trên lộ trình điều phối (dispatch_orders status = 'approved')
        const dspRes = await client.query(
          `SELECT d.id, d.dispatch_code, d.source_hub_id, d.destination_hub_id,
                  d.quantity, d.destination_slots_held, d.created_by, d.approved_by,
                  sh.name AS source_name, dh.name AS dest_name
           FROM dispatch_orders d
           JOIN dispatch_vehicles dv ON dv.dispatch_id = d.id
           JOIN hubs sh ON sh.id = d.source_hub_id
           JOIN hubs dh ON dh.id = d.destination_hub_id
           WHERE dv.vehicle_id = $1 AND d.status = 'approved'
           ORDER BY d.created_at DESC LIMIT 1 FOR UPDATE OF d`,
          [vehicleId],
        );

        if (dspRes.rowCount) {
          const d = dspRes.rowCount ? dspRes.rows[0] : null;
          effectiveUserId = effectiveUserId || d.approved_by || d.created_by;

          // Giải phóng ngay 1 ô đỗ đã khóa trước tại Hub đích của lệnh điều phối
          if (d.destination_slots_held > 0) {
            await client.query(
              "UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1",
              [d.destination_hub_id],
            );
            await client.query(
              "UPDATE dispatch_orders SET destination_slots_held = GREATEST(0, destination_slots_held - 1) WHERE id = $1",
              [d.id],
            );
          }

          if (breakdownType === "midroute" || isOutOfBattery) {
            await client.query(
              `UPDATE vehicles
               SET status = 'maintenance',
                   hub_id = NULL,
                   battery = CASE WHEN $2 THEN 0 ELSE battery END,
                   updated_at = now()
               WHERE id = $1`,
              [vehicleId, isOutOfBattery],
            );

            const remRes = await client.query(
              `SELECT count(*) FILTER (WHERE v2.status = 'in_transit')::int AS rem_transit,
                      count(*) FILTER (WHERE v2.status <> 'maintenance')::int AS deliverable
               FROM dispatch_vehicles dv2
               JOIN vehicles v2 ON v2.id = dv2.vehicle_id
               WHERE dv2.dispatch_id = $1`,
              [d.id],
            );
            const remTransit = remRes.rows[0]?.rem_transit ?? 0;
            const deliverable = remRes.rows[0]?.deliverable ?? 0;
            if (remTransit === 0) {
              if (deliverable === 0) {
                await client.query(
                  `UPDATE dispatch_orders
                   SET status = 'cancelled', completed_at = now(), destination_slots_held = 0,
                       rejection_reason = $2
                   WHERE id = $1`,
                  [d.id, isOutOfBattery ? "Phương tiện cạn pin 0% giữa đường điều chuyển" : "Phương tiện gặp sự cố hỏng giữa đường điều chuyển"],
                );
              } else {
                await client.query(
                  "UPDATE dispatch_orders SET status = 'completed', completed_at = now(), destination_slots_held = 0 WHERE id = $1",
                  [d.id],
                );
              }
            }

            mqttVehicleUpdate = {
              action: "stop",
              dispatchId: d.id,
              vehicleId,
            };
            title = isOutOfBattery
              ? `Xe điều phối ${vehicleId} cạn pin 0% giữa đường`
              : `Xe điều phối ${vehicleId} hỏng giữa đường`;
            location = `Tuyến điều phối ${d.source_name} → ${d.dest_name} · ${vehicleId}`;
            finalDescription = `Xe ${vehicleId} thuộc lệnh ${d.dispatch_code} ${isOutOfBattery ? "cạn pin 0%" : "báo hỏng"} trên đường: Đã dừng lộ trình, hoàn trả 1 chỗ đỗ tại ${d.dest_name} và chờ thu hồi.${description ? ` Ghi chú: ${description}` : ""}`;
          } else {
            // to_hub cho xe đang điều phối: chuyển hướng về Hub gần nhất có chỗ và giữ trạng thái bảo trì khi tới nơi
            const nearestHub = await selectBestHubForEmergencyOrCharge(
              client,
              { latitude: veh.latitude, longitude: veh.longitude },
              { preferChargers: false },
            );
            await client.query(
              "DELETE FROM dispatch_vehicles WHERE dispatch_id = $1 AND vehicle_id = $2",
              [d.id, vehicleId],
            );
            const remRes = await client.query(
              `SELECT count(*)::int AS total_assigned,
                      count(*) FILTER (WHERE v2.status = 'in_transit')::int AS rem_transit
               FROM dispatch_vehicles dv2
               JOIN vehicles v2 ON v2.id = dv2.vehicle_id
               WHERE dv2.dispatch_id = $1`,
              [d.id],
            );
            const totalAssigned = remRes.rows[0]?.total_assigned ?? 0;
            const remTransit = remRes.rows[0]?.rem_transit ?? 0;
            if (totalAssigned === 0) {
              await client.query(
                `UPDATE dispatch_orders
                 SET status = 'cancelled', completed_at = now(), destination_slots_held = 0,
                     rejection_reason = $2
                 WHERE id = $1`,
                [d.id, `Chuyển hướng khẩn cấp về ${nearestHub?.name || "Hub gần nhất"}`],
              );
            } else {
              await client.query("UPDATE dispatch_orders SET quantity = GREATEST(1, $2) WHERE id = $1", [d.id, totalAssigned]);
              if (remTransit === 0) {
                await client.query(
                  "UPDATE dispatch_orders SET status = 'completed', completed_at = now(), destination_slots_held = 0 WHERE id = $1",
                  [d.id],
                );
              }
            }

            if (nearestHub) {
              emergencyHubId = nearestHub.id;
              emergencyHubName = nearestHub.name;
              if (nearestHub.free_parking > 0) {
                await client.query("UPDATE hubs SET free_parking = free_parking - 1 WHERE id = $1", [nearestHub.id]);
                emergencySlotHeld = true;
                emergencySlotKind = "parking";
              } else if (nearestHub.free_chargers > 0) {
                await client.query("UPDATE hubs SET free_chargers = free_chargers - 1 WHERE id = $1", [nearestHub.id]);
                emergencySlotHeld = true;
                emergencySlotKind = "charger";
              }
              const divertCode = transactionCode("INC");
              const newSourceHubId = d.source_hub_id === nearestHub.id ? d.destination_hub_id : d.source_hub_id;
              const newOrder = await client.query(
                `INSERT INTO dispatch_orders
                   (dispatch_code, source_hub_id, destination_hub_id, quantity, destination_slots_held, status, created_by, approved_by)
                 VALUES ($1, $2, $3, 1, $4, 'approved', $5, $5)
                 RETURNING id`,
                [divertCode, newSourceHubId, nearestHub.id, emergencySlotKind === "parking" ? 1 : 0, effectiveUserId],
              );
              const newDispatchId = newOrder.rows[0].id;
              await client.query(
                "INSERT INTO dispatch_vehicles (dispatch_id, vehicle_id) VALUES ($1, $2)",
                [newDispatchId, vehicleId],
              );
              const originPoint = { latitude: Number(veh.latitude), longitude: Number(veh.longitude) };
              const destPoint = { latitude: Number(nearestHub.latitude), longitude: Number(nearestHub.longitude) };
              const roadRoute = shortestRoadPath(originPoint, destPoint);
              const waypoints = roadRoute?.geometry && roadRoute.geometry.length > 1
                ? roadRoute.geometry
                : [originPoint, destPoint];
              const distKm = roadRoute?.distanceKm || haversineKm(originPoint, destPoint) || 0.6;
              mqttVehicleUpdate = {
                action: "reroute",
                oldDispatchId: d.id,
                newDispatchId,
                vehicleId,
                sourceHubId: newSourceHubId,
                destinationHubId: nearestHub.id,
                waypoints,
                distanceKm: distKm,
                durationMs: Math.round(Math.max(15_000, Math.min(45_000, distKm * 25_000))),
              };
            } else {
              await client.query("UPDATE vehicles SET status = 'maintenance', hub_id = NULL, updated_at = now() WHERE id = $1", [vehicleId]);
              mqttVehicleUpdate = { action: "stop", dispatchId: d.id, vehicleId };
            }

            title = `Sự cố xe điều phối ${vehicleId} · Về trạm khẩn cấp`;
            location = `${d.source_name} → Khẩn cấp về ${emergencyHubName || "Ngoài trạm"} · ${vehicleId}`;
            finalDescription = `Xe điều phối ${vehicleId} báo lỗi kỹ thuật: Đã hoàn trả chỗ đỗ tại ${d.dest_name}${emergencyHubName ? ` và khóa chỗ khẩn cấp, chuyển hướng về ${emergencyHubName}` : ""}.${description ? ` Ghi chú: ${description}` : ""}`;
          }
        } else {
          // Trường hợp xe bị kẹt in_transit không còn lệnh approved nào
          await client.query(
            `UPDATE vehicles
             SET status = 'maintenance',
                 hub_id = CASE WHEN $2 = 'midroute' OR $3 THEN NULL ELSE hub_id END,
                 battery = CASE WHEN $3 THEN 0 ELSE battery END,
                 updated_at = now()
             WHERE id = $1`,
            [vehicleId, breakdownType, isOutOfBattery],
          );
          emergencyHubId = breakdownType === "midroute" ? null : (veh.hub_id || null);
          title = `Báo hỏng phương tiện ${vehicleId}`;
          location = `${veh.hub_name || "Ngoài trạm"} · ${vehicleId}`;
          finalDescription = description || `Phương tiện ${vehicleId} được chuyển sang bảo trì kỹ thuật.`;
        }
      } else {
        // Xe đang đỗ tại Hub (hoặc đã được giữ chỗ reserved)
        if (veh.status === "reserved") {
          const heldRes = await client.query(
            `SELECT id, hub_id, vehicle_id, owned_vehicle_id, resource_kind, destination_hub_id, destination_parking_held
             FROM reservations
             WHERE vehicle_id = $1 AND status = 'held'
             FOR UPDATE`,
            [vehicleId],
          );
          for (const r of heldRes.rows) {
            if (r.destination_parking_held && r.destination_hub_id) {
              await client.query("UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1", [r.destination_hub_id]);
            }
            await client.query("UPDATE reservations SET status = 'cancelled' WHERE id = $1", [r.id]);
          }
        }
        emergencyHubId = veh.hub_id || null;
        await client.query("UPDATE vehicles SET status = 'maintenance', updated_at = now() WHERE id = $1", [vehicleId]);
        title = `Báo hỏng phương tiện ${vehicleId} tại trạm`;
        location = `${veh.hub_name || "Ngoài trạm"} · ${vehicleId}`;
        finalDescription = description || `Phương tiện ${vehicleId} được chuyển sang chế độ bảo trì kỹ thuật.`;
      }
    }

    const incidentCode = transactionCode("INC");
    const result = await client.query(
      `INSERT INTO incidents
         (incident_code, user_id, vehicle_id, hub_id, emergency_slot_held, emergency_slot_kind,
          title, description, location, severity)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'critical')
       RETURNING id, incident_code, vehicle_id, hub_id, title, description, location, severity, status, created_at`,
      [incidentCode, effectiveUserId, vehicleId, emergencyHubId, emergencySlotHeld, emergencySlotKind, title, finalDescription, location],
    );
    createdRow = result.rows[0];
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (mqttVehicleUpdate) {
    publishMqtt("hubly/dispatch/vehicle-update", mqttVehicleUpdate).catch((err) => {
      process.stderr.write(`Failed to publish dispatch breakdown update: ${err.message}\n`);
    });
  }
  await promoteReservationQueues().catch(() => {});
  await autoProposeDispatches({ rebalanceAfterChange: true }).catch(() => {});
  return formatIncident(createdRow);
}

export async function reportVehicleBreakdown(actorUserId, vehicleId, options = {}) {
  return createIncident(actorUserId, {
    vehicleId,
    breakdownType: options.breakdownType || "midroute",
    description: options.description || "",
    isOutOfBattery: Boolean(options.isOutOfBattery),
  });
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
  let updatedRow = null;
  let needsChargingCheck = false;
  try {
    await client.query("BEGIN");
    const prevIncRes = await client.query(
      `SELECT id, status, emergency_slot_held, emergency_slot_kind
       FROM incidents WHERE id = $1 FOR UPDATE`,
      [incidentId],
    );
    if (!prevIncRes.rowCount) {
      const error = new Error("Không tìm thấy sự cố.");
      error.status = 404;
      throw error;
    }
    const prevInc = prevIncRes.rows[0];
    const result = await client.query(
      `UPDATE incidents
       SET status = $2,
           assigned_to = $3,
           emergency_slot_held = CASE WHEN $2 = 'resolved' THEN false ELSE emergency_slot_held END,
           emergency_slot_kind = CASE WHEN $2 = 'resolved' THEN NULL ELSE emergency_slot_kind END,
           updated_at = now()
       WHERE id = $1
       RETURNING id, incident_code, vehicle_id, hub_id,
         title, description, location, severity, status, created_at`,
      [incidentId, databaseStatus, operatorId],
    );
    const row = {
      ...result.rows[0],
      emergency_slot_held: prevInc.emergency_slot_held,
      emergency_slot_kind: prevInc.emergency_slot_kind,
    };
    updatedRow = row;
    if (databaseStatus === "resolved" && prevInc.status !== "resolved" && row.vehicle_id) {
      const vehRes = await client.query(
        `SELECT id, hub_id, latitude, longitude, battery, battery_capacity_kwh, status
         FROM vehicles WHERE id = $1 FOR UPDATE`,
        [row.vehicle_id],
      );
      if (vehRes.rowCount) {
        const veh = vehRes.rows[0];
        const closedTrips = await client.query(
          `UPDATE trips SET ended_at = now(), destination_parking_held = false
           WHERE vehicle_id = $1 AND ended_at IS NULL
           RETURNING destination_hub_id, destination_parking_held`,
          [row.vehicle_id],
        );
        const closedTripHeldParking = Boolean(closedTrips.rows[0]?.destination_parking_held);

        if (row.emergency_slot_kind === "charger" && row.hub_id) {
          await client.query("UPDATE hubs SET free_chargers = free_chargers + 1 WHERE id = $1", [row.hub_id]);
        }

        if (veh.hub_id === null) {
          // Xe đang dừng bảo trì ngoài đường ("Ngoài trạm") -> thu hồi về Hub đích khẩn cấp hoặc Hub gần nhất
          const preferredRecoveryHubId = row.hub_id || closedTrips.rows[0]?.destination_hub_id || null;
          const recoveryHub = await selectBestHubForEmergencyOrCharge(
            client,
            { latitude: veh.latitude, longitude: veh.longitude },
            { preferChargers: Number(veh.battery) < 20, preferredHubId: preferredRecoveryHubId },
          );
          if (recoveryHub) {
            const alreadyHeldParkingAtTarget = (
              (closedTripHeldParking && closedTrips.rows[0]?.destination_hub_id === recoveryHub.id)
              || (row.emergency_slot_kind === "parking" && row.hub_id === recoveryHub.id && closedTrips.rowCount > 0)
            );
            if (!alreadyHeldParkingAtTarget) {
              await client.query(
                "UPDATE hubs SET free_parking = GREATEST(0, free_parking - 1) WHERE id = $1",
                [recoveryHub.id],
              );
            }
            const recoveredBattery = Number(veh.battery) === 0 ? 15 : Number(veh.battery);
            await client.query(
              `UPDATE vehicles
               SET hub_id = $2,
                   latitude = $3,
                   longitude = $4,
                   battery = $5,
                   status = CASE WHEN $5 < 20 THEN 'low_battery' ELSE 'ready' END,
                   updated_at = now()
               WHERE id = $1`,
              [veh.id, recoveryHub.id, recoveryHub.latitude, recoveryHub.longitude, recoveredBattery],
            );
            if (recoveredBattery < 20) {
              await ensureFleetVehicleCharging(client, {
                hubId: recoveryHub.id,
                vehicleId: veh.id,
                battery: recoveredBattery,
                capacity: veh.battery_capacity_kwh,
                urgent: true,
              });
              needsChargingCheck = true;
            }
          }
        } else {
          if (row.emergency_slot_kind === "charger") {
            await client.query(
              "UPDATE hubs SET free_parking = GREATEST(0, free_parking - 1) WHERE id = $1",
              [veh.hub_id],
            );
          }
          const recoveredBattery = Number(veh.battery) === 0 ? 15 : Number(veh.battery);
          await client.query(
            `UPDATE vehicles
             SET battery = $2,
                 status = CASE WHEN $2 < 20 THEN 'low_battery' ELSE 'ready' END,
                 updated_at = now()
             WHERE id = $1 AND status = 'maintenance'`,
            [veh.id, recoveredBattery],
          );
          if (recoveredBattery < 20) {
            await ensureFleetVehicleCharging(client, {
              hubId: veh.hub_id,
              vehicleId: veh.id,
              battery: recoveredBattery,
              capacity: veh.battery_capacity_kwh,
              urgent: true,
            });
            needsChargingCheck = true;
          }
        }
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (needsChargingCheck) {
    await scheduleChargingQueues().catch(() => {});
  }
  await promoteReservationQueues().catch(() => {});
  await autoProposeDispatches({ rebalanceAfterChange: true }).catch(() => {});
  return formatIncident(updatedRow);
}

export async function autoProposeDispatches(options = {}) {
  const rebalanceAfterChange = Boolean(options.rebalanceAfterChange);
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
      `SELECT id, source_hub_id, destination_hub_id, quantity,
              (created_at < now() - interval '30 minutes') AS is_stale
       FROM dispatch_orders WHERE status = 'proposed'
       ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
    );

    const hubsResult = await client.query(
      `WITH stationed AS (
         SELECT v.hub_id,
           count(*) FILTER (WHERE v.status = 'ready' AND v.battery > 50)::int AS available_vehicles,
           count(*) FILTER (WHERE v.status = 'ready' AND v.battery >= 20)::int AS dispatchable_vehicles,
           count(*) FILTER (WHERE v.status NOT IN ('in_use', 'in_transit'))::int AS stationed_vehicles
         FROM vehicles v
         WHERE v.hub_id IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM trips t WHERE t.vehicle_id = v.id AND t.ended_at IS NULL
           )
         GROUP BY v.hub_id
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
         SELECT t.destination_hub_id AS hub_id,
           count(t.id)::int AS cnt,
           count(t.id) FILTER (WHERE NOT t.destination_parking_held)::int AS unheld_cnt
         FROM trips t
         JOIN vehicles v ON v.id = t.vehicle_id
         WHERE t.ended_at IS NULL AND v.status IN ('in_use', 'maintenance')
         GROUP BY t.destination_hub_id
       ),
       incoming_res AS (
         SELECT target_hub_id AS hub_id,
           count(*)::int AS cnt,
           count(*) FILTER (WHERE resource_kind = 'parking')::int AS personal_cnt
         FROM (
           SELECT destination_hub_id AS target_hub_id, resource_kind
           FROM reservations
           WHERE status = 'held' AND expires_at > now()
             AND resource_kind = 'vehicle' AND destination_parking_held = true
             AND destination_hub_id IS NOT NULL
           UNION ALL
           SELECT hub_id AS target_hub_id, resource_kind
           FROM reservations
           WHERE status = 'held' AND expires_at > now()
             AND resource_kind = 'parking'
         ) r
         GROUP BY target_hub_id
       )
       SELECT h.id, h.name,
         GREATEST(0, h.free_parking - COALESCE(itrp.unheld_cnt, 0))::int AS free_parking,
         h.free_chargers,
         COALESCE(s.available_vehicles, 0)::int AS available_vehicles,
         COALESCE(s.dispatchable_vehicles, 0)::int AS dispatchable_vehicles,
         COALESCE(s.stationed_vehicles, 0)::int AS stationed_vehicles,
         (COALESCE(idsp.cnt, 0) + COALESCE(itrp.cnt, 0) + COALESCE(ires.cnt, 0))::int AS incoming_vehicles,
         (
           COALESCE(s.stationed_vehicles, 0)
           + COALESCE(idsp.cnt, 0)
           + COALESCE(itrp.cnt, 0)
           + COALESCE(ires.cnt, 0)
         )::int AS total_vehicles,
         (
           COALESCE(s.stationed_vehicles, 0)
           + COALESCE(idsp.cnt, 0)
           + COALESCE(itrp.cnt, 0)
           + (COALESCE(ires.cnt, 0) - COALESCE(ires.personal_cnt, 0))
         )::int AS total_shared_vehicles,
         (
           COALESCE(s.stationed_vehicles, 0)
           + COALESCE(idsp.cnt, 0)
           + (COALESCE(itrp.cnt, 0) - COALESCE(itrp.unheld_cnt, 0))
           + COALESCE(ires.cnt, 0)
           + h.free_parking
         )::int AS total_parking_slots
       FROM hubs h
       LEFT JOIN stationed s ON s.hub_id = h.id
       LEFT JOIN incoming_dsp idsp ON idsp.hub_id = h.id
       LEFT JOIN incoming_trp itrp ON itrp.hub_id = h.id
       LEFT JOIN incoming_res ires ON ires.hub_id = h.id`,
    );
    const hubs = hubsResult.rows.map((h) => ({
      id: h.id,
      name: h.name,
      freeParking: h.free_parking,
      freeChargers: h.free_chargers,
      totalVehicles: h.total_vehicles,
      totalSharedVehicles: h.total_shared_vehicles,
      totalParkingSlots: h.total_parking_slots,
      stationedVehicles: h.stationed_vehicles,
      incomingVehicles: h.incoming_vehicles,
      availableVehicles: h.available_vehicles,
      dispatchableVehicles: h.dispatchable_vehicles,
      utilization: calculateHubUtilization({
        totalVehicles: h.total_vehicles,
        freeParking: h.free_parking,
        totalParkingSlots: h.total_parking_slots,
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
      const afterExSourcePct = exSource && exSource.totalParkingSlots > 0
        ? Math.round(((exSource.totalVehicles - existing.quantity) / exSource.totalParkingSlots) * 100)
        : 0;
      const afterExDestPct = exDest && exDest.totalParkingSlots > 0
        ? Math.round(((exDest.totalVehicles + existing.quantity) / exDest.totalParkingSlots) * 100)
        : 100;
      const existingCausesImbalance = afterExSourcePct < 20 || afterExDestPct > 80;
      const planChanged = Boolean(
        bestPlan && (
          existing.source_hub_id !== bestPlan.source.id
          || existing.destination_hub_id !== bestPlan.dest.id
          || existing.quantity !== bestPlan.quantity
        ),
      );

      if ((existingInvalid || existingCausesImbalance || planChanged) && bestPlan) {
        await client.query(
          `UPDATE dispatch_orders
           SET source_hub_id = $2, destination_hub_id = $3, quantity = $4
           WHERE id = $1 AND status = 'proposed'`,
          [existing.id, bestPlan.source.id, bestPlan.dest.id, bestPlan.quantity],
        );
        await client.query("COMMIT");
        return existing.id;
      }
      const bothHubsAlreadyBalanced = Boolean(
        exSource && exDest
        && exSource.utilization >= 20 && exSource.utilization <= 80
        && exDest.utilization >= 20 && exDest.utilization <= 80,
      );
      if ((existingInvalid || Boolean(existing.is_stale) || (rebalanceAfterChange && (existingCausesImbalance || bothHubsAlreadyBalanced))) && !bestPlan) {
        await client.query(
          `UPDATE dispatch_orders
           SET status = 'cancelled', rejection_reason = 'Tự động hủy do mạng lưới các Hub đã cân bằng ổn định'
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
  let hasLowBatteryArrivals = false;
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
      `UPDATE vehicles v
       SET hub_id = $2,
           latitude = $3,
           longitude = $4,
           status = CASE
             WHEN EXISTS (
               SELECT 1 FROM incidents inc
               WHERE inc.vehicle_id = v.id AND inc.status <> 'resolved' AND inc.severity = 'critical'
             ) THEN 'maintenance'
             WHEN v.battery < 20 THEN 'low_battery'
             ELSE 'ready'
           END,
           updated_at = now()
       FROM dispatch_vehicles dv
       WHERE dv.dispatch_id = $1 AND dv.vehicle_id = v.id AND v.status = 'in_transit'
       RETURNING v.id, v.battery, v.battery_capacity_kwh, v.status`,
      [dispatchId, details.destination_hub_id, details.latitude, details.longitude],
    );
    const arrivedCount = updated.rowCount;
    for (const arrivedVeh of updated.rows) {
      if (arrivedVeh.status === "low_battery") {
        await ensureFleetVehicleCharging(client, {
          hubId: details.destination_hub_id,
          vehicleId: arrivedVeh.id,
          battery: arrivedVeh.battery,
          capacity: arrivedVeh.battery_capacity_kwh,
          urgent: true,
        });
        hasLowBatteryArrivals = true;
      }
    }
    // Hoàn trả lại ô đỗ đã giữ trước tại Hub đích cho những xe gặp sự cố/chuyển hướng không về tới nơi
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
    publishMqtt(`hubly/dispatch/cancel/${dispatchId}`, {
      dispatchId,
      arrivedDestination: {
        hubId: details.destination_hub_id,
        latitude: Number(details.latitude),
        longitude: Number(details.longitude),
      },
    }).catch(() => {});
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  if (hasLowBatteryArrivals) {
    await scheduleChargingQueues().catch(() => {});
  }
  await promoteReservationQueues().catch(() => {});
  await autoProposeDispatches({ rebalanceAfterChange: true }).catch(() => {});
  return (await listDispatches()).find((dispatch) => dispatch.id === dispatchId);
}

export async function listOperatorVehicles() {
  const result = await pool.query(
    `SELECT v.id, v.hub_id,
            COALESCE(h.name, trp_src_h.name, dsp_src_h.name) AS hub_name,
            v.latitude, v.longitude,
            v.battery, v.battery_capacity_kwh, v.status, v.updated_at,
            active_dsp.dispatch_code,
            COALESCE(dest_h.name, trp_dest_h.name) AS destination_hub_name,
            COALESCE(active_trp.charging_requested, false) AS charging_requested
     FROM vehicles v
     LEFT JOIN hubs h ON h.id = v.hub_id
     LEFT JOIN (
       SELECT DISTINCT ON (dv.vehicle_id) dv.vehicle_id, d.dispatch_code, d.source_hub_id, d.destination_hub_id
       FROM dispatch_vehicles dv
       JOIN dispatch_orders d ON d.id = dv.dispatch_id AND d.status = 'approved'
       ORDER BY dv.vehicle_id, d.created_at DESC
     ) active_dsp ON active_dsp.vehicle_id = v.id
     LEFT JOIN hubs dsp_src_h ON dsp_src_h.id = active_dsp.source_hub_id
     LEFT JOIN hubs dest_h ON dest_h.id = active_dsp.destination_hub_id
     LEFT JOIN (
       SELECT DISTINCT ON (t.vehicle_id) t.vehicle_id, t.start_hub_id, t.destination_hub_id, t.charging_requested
       FROM trips t
       WHERE t.ended_at IS NULL
       ORDER BY t.vehicle_id, t.started_at DESC
     ) active_trp ON active_trp.vehicle_id = v.id
     LEFT JOIN hubs trp_src_h ON trp_src_h.id = active_trp.start_hub_id
     LEFT JOIN hubs trp_dest_h ON trp_dest_h.id = active_trp.destination_hub_id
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
    chargingRequested: Boolean(r.charging_requested),
  }));
}


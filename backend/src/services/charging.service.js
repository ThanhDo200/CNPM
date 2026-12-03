import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { pool } from "../db/pool.js";
import { clearRetainedMqttMessage, publishMqtt } from "../iot/mqtt.transport.js";
import { haversineKm, nearestHubs, roadDistanceOrFallback } from "./routing.service.js";

const DEVICE_ID_PREFIX = "HV-";
const CHARGING_COMMAND_TOPIC = (sessionId) => `hubly/charging/command/start/${sessionId}`;

function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}

function randomBatteryCapacity() {
  return Math.round((0.5 + Math.random() * 0.5) * 100) / 100;
}

function estimatedMinutesToTarget(battery, capacity, target) {
  const percentToAdd = Math.max(0, target - Number(battery));
  return (Number(capacity) * percentToAdd / 100 / (0.75 * 0.75)) * 60;
}

export function compareChargingPriority(left, right, highDemand) {
  if (Boolean(left.urgent) !== Boolean(right.urgent)) return left.urgent ? -1 : 1;
  const leftBattery = Number(left.battery);
  const rightBattery = Number(right.battery);
  const leftTarget = highDemand && !left.owned_vehicle_id ? 20 : 100;
  const rightTarget = highDemand && !right.owned_vehicle_id ? 20 : 100;
  const leftScore = highDemand
    ? estimatedMinutesToTarget(leftBattery, left.capacity, leftTarget)
    : leftBattery;
  const rightScore = highDemand
    ? estimatedMinutesToTarget(rightBattery, right.capacity, rightTarget)
    : rightBattery;
  if (leftScore !== rightScore) return leftScore - rightScore;
  return new Date(left.requested_at).getTime() - new Date(right.requested_at).getTime();
}

export function chargingTargetBattery(isOwnedVehicle, highDemand, currentBattery = 0) {
  if (isOwnedVehicle || !highDemand) return 100;
  // Xe chung lúc cao điểm: Sạc nhanh lên tối thiểu 50% (đáp ứng điều kiện cho mượn lại theo UC01)
  // và ít nhất phải lớn hơn dung lượng pin hiện tại (tránh bị tụt ngược)
  return Math.min(100, Math.max(Number(currentBattery) + 10, 50));
}

export function selectChargingHub(location, hubs) {
  if (!location
    || location.latitude === null || location.latitude === undefined || !Number.isFinite(Number(location.latitude))
    || location.longitude === null || location.longitude === undefined || !Number.isFinite(Number(location.longitude))) {
    return null;
  }
  const validHubs = hubs.filter(
    (h) => h.latitude !== null && h.latitude !== undefined && Number.isFinite(Number(h.latitude))
      && h.longitude !== null && h.longitude !== undefined && Number.isFinite(Number(h.longitude)),
  );
  const nearestAvailable = nearestHubs(location, validHubs, "charging")[0];
  if (nearestAvailable) return nearestAvailable;
  return validHubs
    .map((hub) => {
      const roadInfo = roadDistanceOrFallback(location, hub);
      return {
        ...hub,
        hasRoadRoute: Boolean(roadInfo.route),
        distanceKm: roadInfo.distanceKm,
      };
    })
    .sort((left, right) => (
      Number(right.hasRoadRoute) - Number(left.hasRoadRoute)
      || left.distanceKm - right.distanceKm
      || left.id.localeCompare(right.id)
    ))[0] ?? null;
}

export async function registerOwnedVehicle(userId, { name }) {
  const deviceId = `${DEVICE_ID_PREFIX}${randomUUID().replaceAll("-", "").toUpperCase()}`;
  const deviceToken = randomBytes(32).toString("base64url");
  const result = await pool.query(
    `INSERT INTO owned_vehicles
       (user_id, device_id, device_token_hash, name, battery, battery_capacity_kwh)
     VALUES ($1, $2, $3, $4, 50, $5)
     RETURNING id, device_id, name, hub_id, latitude, longitude,
       battery, battery_capacity_kwh, status, created_at`,
    [userId, deviceId, hashToken(deviceToken), name, randomBatteryCapacity()],
  );
  return {
    vehicle: mapOwnedVehicle(result.rows[0]),
    deviceToken,
    topic: `hubly/owned-telemetry/${deviceId}`,
  };
}

function mapOwnedVehicle(vehicle) {
  return {
    id: vehicle.id,
    deviceId: vehicle.device_id,
    name: vehicle.name,
    hubId: vehicle.hub_id,
    hubName: vehicle.hub_name,
    latitude: vehicle.latitude === null || vehicle.latitude === undefined ? null : Number(vehicle.latitude),
    longitude: vehicle.longitude === null || vehicle.longitude === undefined ? null : Number(vehicle.longitude),
    battery: vehicle.battery,
    batteryCapacityKwh: Number(vehicle.battery_capacity_kwh),
    status: vehicle.status,
    lastSeenAt: vehicle.last_seen_at ? new Date(vehicle.last_seen_at).getTime() : null,
    chargingSession: vehicle.session_id ? {
      id: vehicle.session_id,
      status: vehicle.session_status,
      battery: vehicle.session_battery,
      targetBattery: vehicle.target_battery,
      hubName: vehicle.session_hub_name,
      chargerPowerKw: vehicle.charger_power_kw === null ? null : Number(vehicle.charger_power_kw),
      chargerEfficiency: vehicle.charger_efficiency === null ? null : Number(vehicle.charger_efficiency),
      deadlineAt: new Date(vehicle.deadline_at).getTime(),
      completedAt: vehicle.completed_at ? new Date(vehicle.completed_at).getTime() : null,
      pickupDeadlineAt: vehicle.pickup_deadline_at ? new Date(vehicle.pickup_deadline_at).getTime() : null,
      overduePenalized: Boolean(vehicle.overdue_penalized),
    } : null,
  };
}

export async function listOwnedVehicles(userId) {
  const result = await pool.query(
    `SELECT ov.id, ov.device_id, ov.name, ov.hub_id, h.name AS hub_name,
       ov.latitude, ov.longitude, ov.battery, ov.battery_capacity_kwh,
       ov.status, ov.last_seen_at,
       cs.id AS session_id, cs.status AS session_status,
       cs.battery_current AS session_battery, cs.target_battery,
       cs.charger_power_kw, cs.charger_efficiency, cs.deadline_at, cs.completed_at,
       cs.pickup_deadline_at, cs.overdue_penalized,
       cs.session_hub_name
     FROM owned_vehicles ov
     LEFT JOIN hubs h ON h.id = ov.hub_id
     LEFT JOIN LATERAL (
       SELECT cs.id, cs.status, cs.battery_current, cs.target_battery,
         cs.charger_power_kw, cs.charger_efficiency, cs.deadline_at,
         cs.completed_at, cs.pickup_deadline_at, cs.overdue_penalized,
         h.name AS session_hub_name
       FROM charging_sessions cs
       JOIN hubs h ON h.id = cs.hub_id
       WHERE cs.owned_vehicle_id = ov.id
       ORDER BY cs.requested_at DESC
       LIMIT 1
     ) cs ON true
     WHERE ov.user_id = $1
     ORDER BY ov.created_at DESC`,
    [userId],
  );
  return result.rows.map(mapOwnedVehicle);
}

export async function requestOwnedVehicleCharging(userId, vehicleId) {
  const client = await pool.connect();
  let session;
  try {
    await client.query("BEGIN");
    await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const activeTrip = await client.query(
      "SELECT 1 FROM trips WHERE user_id = $1 AND ended_at IS NULL LIMIT 1",
      [userId],
    );
    if (activeTrip.rowCount) {
      const error = new Error("Bạn đang có chuyến đi chưa kết thúc (Quota = 1).");
      error.status = 409;
      throw error;
    }
    const activeReservation = await client.query(
      `SELECT id, hub_id, vehicle_id, owned_vehicle_id, resource_kind, status,
              destination_hub_id, destination_parking_held
       FROM reservations
       WHERE user_id = $1 AND status IN ('held', 'queued')
       FOR UPDATE`,
      [userId],
    );
    let divertedFromHub = null;
    if (activeReservation.rowCount) {
      const existingRes = activeReservation.rows[0];
      // Cho phép xe cá nhân đang giữ chỗ đỗ/sạc chuyển hướng giữa chừng sang yêu cầu sạc thông minh
      if (existingRes.owned_vehicle_id === vehicleId && ["parking", "charging"].includes(existingRes.resource_kind)) {
        if (existingRes.status === "held") {
          const col = existingRes.resource_kind === "parking" ? "free_parking" : "free_chargers";
          await client.query(`UPDATE hubs SET ${col} = ${col} + 1 WHERE id = $1`, [existingRes.hub_id]);
        }
        await client.query("UPDATE reservations SET status = 'cancelled' WHERE id = $1", [existingRes.id]);
        divertedFromHub = { hubId: existingRes.hub_id, kind: existingRes.resource_kind };
      } else {
        const error = new Error("Bạn đang có một lượt đặt chỗ khác còn hiệu lực tại Hub (Quota = 1).");
        error.status = 409;
        throw error;
      }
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
      const error = new Error(
        activeOwnedCharge.rows[0].status === "completed"
          ? "Bạn có phương tiện cá nhân vừa sạc đầy đang chờ xác nhận lấy xe (Quota = 1)."
          : "Bạn đã có một phương tiện cá nhân đang sạc hoặc xếp hàng sạc tại Hub (Quota = 1).",
      );
      error.status = 409;
      throw error;
    }
    const vehicle = await client.query(
      `SELECT id, latitude, longitude, battery, battery_capacity_kwh, status
       FROM owned_vehicles WHERE id = $1 AND user_id = $2 FOR UPDATE`,
      [vehicleId, userId],
    );
    if (!vehicle.rowCount) {
      const error = new Error("Không tìm thấy phương tiện của bạn.");
      error.status = 404;
      throw error;
    }
    if (["queued", "charging"].includes(vehicle.rows[0].status)) {
      const error = new Error("Phương tiện đã có một yêu cầu sạc đang chờ hoặc đang thực hiện.");
      error.status = 409;
      throw error;
    }
    const current = vehicle.rows[0];
    if (current.battery >= 100) {
      const error = new Error("Phương tiện đã đầy pin.");
      error.status = 409;
      throw error;
    }
    if (current.latitude === null || current.longitude === null) {
      const error = new Error("Thiết bị chưa gửi vị trí GPS. Vui lòng chờ cập nhật vị trí rồi thử lại.");
      error.status = 409;
      throw error;
    }
    const location = {
      latitude: Number(current.latitude),
      longitude: Number(current.longitude),
    };
    const hubs = await client.query(
      "SELECT id, name, latitude, longitude, free_chargers FROM hubs",
    );
    const hub = selectChargingHub(location, hubs.rows);
    if (!hub) {
      const error = new Error("Hiện chưa có Hub để tiếp nhận yêu cầu sạc.");
      error.status = 503;
      throw error;
    }
    const result = await client.query(
      `INSERT INTO charging_sessions
         (user_id, hub_id, owned_vehicle_id, status, deadline_at, battery_start,
          battery_current, target_battery, battery_capacity_kwh)
       VALUES ($1, $2, $3, 'queued', now() + interval '4 hours', $4, $4, 100, $5)
       RETURNING id, hub_id`,
      [userId, hub.id, vehicleId, current.battery, current.battery_capacity_kwh],
    );
    session = result.rows[0];
    await client.query(
      "UPDATE owned_vehicles SET status = 'queued', hub_id = $2, updated_at = now() WHERE id = $1",
      [vehicleId, hub.id],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  await scheduleChargingQueues();
  try {
    const { autoProposeDispatches, promoteReservationQueues } = await import("./business.service.js");
    await promoteReservationQueues();
    await autoProposeDispatches();
  } catch {
    // ignore background sync errors
  }
  return { sessionId: session.id, status: "queued", hubId: session.hub_id };
}

export async function ensureFleetVehicleCharging(client, { hubId, vehicleId, battery, capacity = 0.75, urgent = false }) {
  if (!hubId || !vehicleId) return null;
  const existing = await client.query(
    `SELECT id FROM charging_sessions
     WHERE vehicle_id = $1 AND status IN ('waiting_trip', 'queued', 'charging')
     LIMIT 1`,
    [vehicleId],
  );
  if (existing.rowCount) return existing.rows[0].id;

  const userRes = await client.query(
    "SELECT id FROM users ORDER BY (role = 'operator') DESC, created_at ASC LIMIT 1",
  );
  if (!userRes.rowCount) return null;

  const safeBattery = Math.max(0, Math.min(99, Number(battery) || 0));
  const safeCap = Math.max(0.5, Math.min(1.0, Number(capacity) || 0.75));
  const inserted = await client.query(
    `INSERT INTO charging_sessions
       (user_id, hub_id, vehicle_id, status, urgent, deadline_at, battery_start,
        battery_current, target_battery, battery_capacity_kwh)
     VALUES ($1, $2, $3, 'queued', $4, now() + interval '4 hours', $5, $5, 100, $6)
     RETURNING id`,
    [userRes.rows[0].id, hubId, vehicleId, Boolean(urgent), safeBattery, safeCap],
  );
  return inserted.rows[0].id;
}

export async function queueTripCharging(client, { userId, vehicleId, hubId, battery, capacity }) {
  const result = await client.query(
    `INSERT INTO charging_sessions
       (user_id, hub_id, vehicle_id, status, urgent, deadline_at, battery_start,
        battery_current, target_battery, battery_capacity_kwh)
     VALUES ($1, $2, $3, 'waiting_trip', true, now() + interval '4 hours', $4, $4, 100, $5)
     RETURNING id`,
    [userId, hubId, vehicleId, battery, capacity],
  );
  return result.rows[0].id;
}

export async function activateTripCharging(client, tripId) {
  const result = await client.query(
    `UPDATE charging_sessions cs SET status = 'queued'
     FROM trips t
     WHERE t.id = $1 AND cs.vehicle_id = t.vehicle_id AND cs.status = 'waiting_trip'
       AND cs.urgent
     RETURNING cs.hub_id`,
    [tripId],
  );
  return result.rows[0]?.hub_id;
}

export async function scheduleChargingQueues() {
  const hubs = await pool.query(
    `SELECT h.id,
       count(v.id) FILTER (WHERE v.status = 'ready')::numeric
         / NULLIF(count(v.id), 0) AS ready_ratio,
       EXISTS (
         SELECT 1 FROM charging_sessions cs
         WHERE cs.hub_id = h.id AND cs.status = 'queued' AND cs.urgent
       ) AS has_urgent
     FROM hubs h
     JOIN charging_sessions cs ON cs.hub_id = h.id AND cs.status = 'queued'
     LEFT JOIN vehicles v ON v.hub_id = h.id
     GROUP BY h.id
     ORDER BY has_urgent DESC,
       COALESCE(count(v.id) FILTER (WHERE v.status = 'ready')::numeric
         / NULLIF(count(v.id), 0), 0) ASC,
       h.id`,
  );
  for (const hub of hubs.rows) {
    await scheduleHubCharging(hub.id);
  }
}

async function scheduleHubCharging(hubId) {
  while (true) {
    const client = await pool.connect();
    let command;
    try {
      await client.query("BEGIN");
      const hub = await client.query("SELECT free_chargers FROM hubs WHERE id = $1 FOR UPDATE", [hubId]);
      if (!hub.rowCount || hub.rows[0].free_chargers < 1) {
        await client.query("COMMIT");
        return;
      }

      const health = await client.query(
        `SELECT count(*) FILTER (WHERE status = 'ready')::numeric
                  / NULLIF(count(*), 0) AS ready_ratio
         FROM vehicles WHERE hub_id = $1`,
        [hubId],
      );
      const highDemand = Number(health.rows[0]?.ready_ratio ?? 0) < 0.2;
      const queuedChargerReservation = await client.query(
        `SELECT 1 FROM reservations
         WHERE hub_id = $1 AND resource_kind = 'charging' AND status = 'queued'
         LIMIT 1`,
        [hubId],
      );
      const urgentSession = await client.query(
        `SELECT 1 FROM charging_sessions
         WHERE hub_id = $1 AND status = 'queued' AND urgent
         LIMIT 1`,
        [hubId],
      );
      if (queuedChargerReservation.rowCount && !urgentSession.rowCount) {
        await client.query("COMMIT");
        return;
      }
      const candidates = await client.query(
        `SELECT cs.id, cs.user_id, cs.vehicle_id, cs.owned_vehicle_id,
             cs.battery_current AS battery,
             cs.battery_capacity_kwh AS capacity,
             cs.urgent, cs.requested_at
         FROM charging_sessions cs
         WHERE cs.hub_id = $1 AND cs.status = 'queued'
         FOR UPDATE OF cs SKIP LOCKED`,
        [hubId],
      );
      if (!candidates.rowCount) {
        await client.query("COMMIT");
        return;
      }

      const selected = candidates.rows.sort(
        (left, right) => compareChargingPriority(left, right, highDemand),
      )[0];
      const targetBattery = chargingTargetBattery(Boolean(selected.owned_vehicle_id), highDemand, selected.battery);
      await client.query("UPDATE hubs SET free_chargers = free_chargers - 1 WHERE id = $1", [hubId]);
      await client.query(
        `UPDATE charging_sessions SET status = 'charging', target_battery = $2, started_at = now()
         WHERE id = $1`,
        [selected.id, targetBattery],
      );
      if (selected.vehicle_id) {
        await client.query("UPDATE vehicles SET status = 'charging' WHERE id = $1", [selected.vehicle_id]);
      } else {
        await client.query(
          "UPDATE owned_vehicles SET status = 'charging', hub_id = $2, updated_at = now() WHERE id = $1",
          [selected.owned_vehicle_id, hubId],
        );
      }
      const session = await client.query(
        `SELECT cs.id, cs.vehicle_id, cs.owned_vehicle_id, cs.battery_current,
           cs.battery_capacity_kwh, cs.target_battery, cs.charger_power_kw,
           cs.charger_efficiency, cs.started_at, ov.device_id
         FROM charging_sessions cs
         LEFT JOIN owned_vehicles ov ON ov.id = cs.owned_vehicle_id
         WHERE cs.id = $1`,
        [selected.id],
      );
      command = {
        sessionId: session.rows[0].id,
        vehicleKind: selected.vehicle_id ? "fleet" : "owned",
        vehicleId: session.rows[0].vehicle_id,
        deviceId: session.rows[0].device_id,
        battery: session.rows[0].battery_current,
        batteryCapacityKwh: Number(session.rows[0].battery_capacity_kwh),
        targetBattery: session.rows[0].target_battery,
        chargerPowerKw: session.rows[0].charger_power_kw === null
          ? undefined : Number(session.rows[0].charger_power_kw),
        chargerEfficiency: session.rows[0].charger_efficiency === null
          ? undefined : Number(session.rows[0].charger_efficiency),
        startedAt: new Date(session.rows[0].started_at).getTime(),
      };
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    try {
      await publishMqtt(CHARGING_COMMAND_TOPIC(command.sessionId), command, { retain: true });
    } catch (error) {
      process.stderr.write(`Unable to send charging command ${command.sessionId}: ${error.message}\n`);
    }
  }
}

export async function resumeChargingSessions() {
  const sessions = await pool.query(
    `SELECT cs.id, cs.vehicle_id, cs.owned_vehicle_id, cs.battery_current,
       cs.battery_capacity_kwh, cs.target_battery, cs.charger_power_kw,
       cs.charger_efficiency, cs.started_at, ov.device_id
     FROM charging_sessions cs
     LEFT JOIN owned_vehicles ov ON ov.id = cs.owned_vehicle_id
     WHERE cs.status = 'charging'`,
  );
  for (const session of sessions.rows) {
    const command = {
      sessionId: session.id,
      vehicleKind: session.vehicle_id ? "fleet" : "owned",
      vehicleId: session.vehicle_id,
      deviceId: session.device_id,
      battery: session.battery_current,
      batteryCapacityKwh: Number(session.battery_capacity_kwh),
      targetBattery: session.target_battery,
      chargerPowerKw: session.charger_power_kw === null ? undefined : Number(session.charger_power_kw),
      chargerEfficiency: session.charger_efficiency === null ? undefined : Number(session.charger_efficiency),
      startedAt: new Date(session.started_at).getTime(),
    };
    try {
      await publishMqtt(CHARGING_COMMAND_TOPIC(command.sessionId), command, { retain: true });
    } catch (error) {
      process.stderr.write(`Unable to resume charging command ${command.sessionId}: ${error.message}\n`);
    }
  }
}

export async function acceptChargingTelemetry(sessionId, telemetry) {
  if (!Number.isInteger(telemetry?.battery) || telemetry.battery < 0 || telemetry.battery > 100
    || !Number.isInteger(telemetry?.targetBattery) || telemetry.targetBattery < 1 || telemetry.targetBattery > 100
    || !Number.isFinite(telemetry?.batteryCapacityKwh)
    || telemetry.batteryCapacityKwh < 0.5 || telemetry.batteryCapacityKwh > 1
    || !["charging", "completed"].includes(telemetry?.status)
    || !Number.isFinite(telemetry?.chargerPowerKw) || telemetry.chargerPowerKw < 0.5 || telemetry.chargerPowerKw > 1
    || !Number.isFinite(telemetry?.chargerEfficiency) || telemetry.chargerEfficiency < 0.6 || telemetry.chargerEfficiency > 0.9) {
    throw new TypeError("Invalid charging telemetry payload.");
  }

  const client = await pool.connect();
  let completedHubId;
  try {
    await client.query("BEGIN");
    const session = await client.query(
      `SELECT cs.id, cs.hub_id, cs.vehicle_id, cs.owned_vehicle_id, cs.target_battery,
         cs.status, cs.battery_current, cs.battery_capacity_kwh, ov.device_id
       FROM charging_sessions cs
       LEFT JOIN owned_vehicles ov ON ov.id = cs.owned_vehicle_id
       WHERE cs.id = $1 FOR UPDATE OF cs`,
      [sessionId],
    );
    if (!session.rowCount || session.rows[0].status !== "charging") {
      await client.query("ROLLBACK");
      return false;
    }
    const current = session.rows[0];
    if (telemetry.targetBattery !== current.target_battery
      || (current.vehicle_id && telemetry.vehicleKind !== "fleet")
      || (current.owned_vehicle_id && telemetry.vehicleKind !== "owned")
      || (current.vehicle_id && telemetry.vehicleId !== current.vehicle_id)
      || (current.owned_vehicle_id && telemetry.deviceId !== current.device_id)
      || Math.abs(telemetry.batteryCapacityKwh - Number(current.battery_capacity_kwh)) > 0.01) {
      await client.query("ROLLBACK");
      throw new TypeError("Charging telemetry does not match the active session.");
    }
    const updatedBattery = Math.min(
      current.target_battery,
      Math.max(current.battery_current, telemetry.battery),
    );
    const completed = telemetry.status === "completed" && updatedBattery >= current.target_battery;
    await client.query(
      `UPDATE charging_sessions SET battery_current = $2, charger_power_kw = $3,
         charger_efficiency = $4,
         status = CASE WHEN $5 THEN 'completed' ELSE 'charging' END,
         completed_at = CASE WHEN $5 THEN now() ELSE completed_at END,
         pickup_deadline_at = CASE WHEN $5 AND owned_vehicle_id IS NOT NULL THEN now() + interval '60 minutes' ELSE pickup_deadline_at END,
         notification_sent_at = CASE WHEN $5 THEN now() ELSE notification_sent_at END
       WHERE id = $1`,
      [sessionId, updatedBattery,
        telemetry.chargerPowerKw, telemetry.chargerEfficiency, completed],
    );
    if (current.vehicle_id) {
      await client.query(
        `UPDATE vehicles SET battery = $2,
           status = CASE WHEN $3 THEN 'ready' ELSE 'charging' END,
           updated_at = now() WHERE id = $1`,
        [current.vehicle_id, updatedBattery, completed],
      );
    } else {
      await client.query(
        `UPDATE owned_vehicles SET battery = $2,
           status = CASE WHEN $3 THEN 'ready' ELSE 'charging' END,
           last_seen_at = now(), updated_at = now()
         WHERE id = $1`,
        [current.owned_vehicle_id, updatedBattery, completed],
      );
    }
    if (completed) {
      await client.query("UPDATE hubs SET free_chargers = free_chargers + 1 WHERE id = $1", [current.hub_id]);
      completedHubId = current.hub_id;
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (completedHubId) {
    try {
      await clearRetainedMqttMessage(CHARGING_COMMAND_TOPIC(sessionId));
    } catch (error) {
      process.stderr.write(`Unable to clear charging command ${sessionId}: ${error.message}\n`);
    }
    await scheduleChargingQueues();
    try {
      const { promoteReservationQueues } = await import("./business.service.js");
      await promoteReservationQueues();
    } catch (error) {
      process.stderr.write(`Promote reservation queues after charge completed failed: ${error.message}\n`);
    }
  }
  return true;
}

async function detectNearestHubId(latitude, longitude) {
  const hubsResult = await pool.query("SELECT id, latitude, longitude FROM hubs");
  const nearestHub = hubsResult.rows
    .map((hub) => ({
      id: hub.id,
      distanceKm: haversineKm(
        { latitude, longitude },
        { latitude: Number(hub.latitude), longitude: Number(hub.longitude) },
      ),
    }))
    .sort((a, b) => a.distanceKm - b.distanceKm)[0];
  return nearestHub && nearestHub.distanceKm <= 0.35 ? nearestHub.id : null;
}

export async function acceptOwnedVehicleTelemetry(deviceId, telemetry) {
  if (typeof telemetry?.deviceToken !== "string" || telemetry.deviceToken.length < 20
    || !Number.isFinite(telemetry?.latitude) || telemetry.latitude < -90 || telemetry.latitude > 90
    || !Number.isFinite(telemetry?.longitude) || telemetry.longitude < -180 || telemetry.longitude > 180
    || !Number.isInteger(telemetry?.battery) || telemetry.battery < 0 || telemetry.battery > 100) {
    const error = new TypeError("Invalid owned vehicle telemetry payload.");
    error.status = 400;
    throw error;
  }
  const result = await pool.query(
    `SELECT id, device_token_hash, status FROM owned_vehicles WHERE device_id = $1`,
    [deviceId],
  );
  if (!result.rowCount) return false;
  const expected = Buffer.from(result.rows[0].device_token_hash, "hex");
  const received = Buffer.from(hashToken(telemetry.deviceToken), "hex");
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    const error = new TypeError("Owned vehicle telemetry authentication failed.");
    error.status = 401;
    throw error;
  }
  const detectedHubId = await detectNearestHubId(telemetry.latitude, telemetry.longitude);

  await pool.query(
    `UPDATE owned_vehicles SET latitude = $2, longitude = $3,
       hub_id = CASE
         WHEN status IN ('queued', 'charging') THEN COALESCE(hub_id, $5)
         ELSE $5
       END,
       battery = CASE WHEN status = 'charging' THEN GREATEST(battery, $4) ELSE $4 END,
       status = CASE
         WHEN status IN ('queued', 'charging', 'maintenance', 'offline') THEN status
         WHEN $4 < 20 THEN 'low_battery'
         ELSE 'ready'
       END,
       last_seen_at = now(), updated_at = now()
     WHERE id = $1`,
    [result.rows[0].id, telemetry.latitude, telemetry.longitude, telemetry.battery, detectedHubId],
  );
  return true;
}

export async function updateOwnedVehicleLocation(userId, vehicleId, { latitude, longitude, battery }) {
  const existing = await pool.query(
    "SELECT id, battery, status FROM owned_vehicles WHERE id = $1 AND user_id = $2",
    [vehicleId, userId],
  );
  if (!existing.rowCount) {
    const error = new Error("Không tìm thấy phương tiện cá nhân của bạn.");
    error.status = 404;
    throw error;
  }
  const nextBattery = Number.isInteger(battery) ? battery : existing.rows[0].battery;
  const detectedHubId = await detectNearestHubId(latitude, longitude);
  const updated = await pool.query(
    `UPDATE owned_vehicles SET latitude = $2, longitude = $3,
       hub_id = CASE
         WHEN status IN ('queued', 'charging') THEN COALESCE(hub_id, $5)
         ELSE $5
       END,
       battery = CASE WHEN status = 'charging' THEN GREATEST(battery, $4) ELSE $4 END,
       status = CASE
         WHEN status IN ('queued', 'charging', 'maintenance', 'offline') THEN status
         WHEN $4 < 20 THEN 'low_battery'
         ELSE 'ready'
       END,
       last_seen_at = now(), updated_at = now()
     WHERE id = $1 AND user_id = $6
     RETURNING id, device_id, name, hub_id, latitude, longitude,
       battery, battery_capacity_kwh, status, last_seen_at`,
    [vehicleId, latitude, longitude, nextBattery, detectedHubId, userId],
  );
  return mapOwnedVehicle(updated.rows[0]);
}

export async function listStudentChargingSessions(userId) {
  const result = await pool.query(
    `SELECT cs.id, cs.status, cs.battery_current, cs.target_battery,
       cs.requested_at, cs.deadline_at, cs.completed_at, cs.pickup_deadline_at,
       cs.overdue_penalized, cs.hub_id, cs.owned_vehicle_id,
       cs.charger_power_kw, cs.charger_efficiency,
       h.name AS hub_name, COALESCE(v.id, ov.id::text) AS vehicle_id,
       COALESCE(v.id, ov.name) AS vehicle_name
     FROM charging_sessions cs
     JOIN hubs h ON h.id = cs.hub_id
     LEFT JOIN vehicles v ON v.id = cs.vehicle_id
     LEFT JOIN owned_vehicles ov ON ov.id = cs.owned_vehicle_id
     WHERE cs.user_id = $1
     ORDER BY cs.requested_at DESC
     LIMIT 10`,
    [userId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    status: row.status,
    battery: row.battery_current,
    targetBattery: row.target_battery,
    chargerPowerKw: row.charger_power_kw === null ? null : Number(row.charger_power_kw),
    chargerEfficiency: row.charger_efficiency === null ? null : Number(row.charger_efficiency),
    requestedAt: new Date(row.requested_at).getTime(),
    deadlineAt: new Date(row.deadline_at).getTime(),
    completedAt: row.completed_at ? new Date(row.completed_at).getTime() : null,
    pickupDeadlineAt: row.pickup_deadline_at ? new Date(row.pickup_deadline_at).getTime() : null,
    overduePenalized: Boolean(row.overdue_penalized),
    hubId: row.hub_id,
    hubName: row.hub_name,
    vehicleId: row.vehicle_id,
    vehicleName: row.vehicle_name,
    ownedVehicleId: row.owned_vehicle_id || null,
  }));
}

export async function expireQueuedChargingSessions() {
  const client = await pool.connect();
  let cancelledCount = 0;
  try {
    await client.query("BEGIN");
    const expired = await client.query(
      `UPDATE charging_sessions SET status = 'cancelled'
       WHERE status IN ('queued', 'waiting_trip') AND deadline_at <= now()
       RETURNING owned_vehicle_id`,
    );
    cancelledCount = expired.rowCount;
    for (const row of expired.rows) {
      if (row.owned_vehicle_id) {
        await client.query(
          `UPDATE owned_vehicles SET status = CASE WHEN battery < 20 THEN 'low_battery' ELSE 'ready' END
           WHERE id = $1 AND status = 'queued'`,
          [row.owned_vehicle_id],
        );
      }
    }
    // Phạt 10 điểm uy tín cho xe cá nhân quá hạn 60 phút không dời xe khỏi trụ sạc (UC02 A2)
    const overdueSessions = await client.query(
      `UPDATE charging_sessions
       SET overdue_penalized = true
       WHERE status = 'completed' AND pickup_deadline_at <= now() AND NOT overdue_penalized
         AND owned_vehicle_id IS NOT NULL
       RETURNING user_id`,
    );
    for (const row of overdueSessions.rows) {
      await client.query(
        "UPDATE users SET trust_score = GREATEST(0, trust_score - 10) WHERE id = $1",
        [row.user_id],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  await scheduleChargingQueues();
  return cancelledCount;
}

export async function pickupOwnedVehicle(userId, vehicleId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const session = await client.query(
      `SELECT cs.id, cs.hub_id, cs.status
       FROM charging_sessions cs
       WHERE cs.owned_vehicle_id = $1 AND cs.user_id = $2 AND cs.status = 'completed'
       ORDER BY cs.completed_at DESC LIMIT 1 FOR UPDATE`,
      [vehicleId, userId],
    );
    if (session.rowCount) {
      await client.query(
        "UPDATE charging_sessions SET pickup_deadline_at = NULL WHERE id = $1",
        [session.rows[0].id],
      );
      await client.query(
        "UPDATE owned_vehicles SET status = 'ready', updated_at = now() WHERE id = $1",
        [vehicleId],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function deleteOwnedVehicle(userId, vehicleId) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const vehicle = await client.query(
      `SELECT id, device_id, name, status
       FROM owned_vehicles
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [vehicleId, userId],
    );
    if (!vehicle.rowCount) {
      const error = new Error("Không tìm thấy phương tiện cá nhân của bạn.");
      error.status = 404;
      throw error;
    }
    const activeSession = await client.query(
      `SELECT id, status, pickup_deadline_at
       FROM charging_sessions
       WHERE owned_vehicle_id = $1
         AND (status = 'charging' OR (status = 'completed' AND pickup_deadline_at IS NOT NULL))
       FOR UPDATE`,
      [vehicleId],
    );
    if (activeSession.rowCount) {
      const sess = activeSession.rows[0];
      const error = new Error(
        sess.status === "charging"
          ? "Phương tiện đang cắm sạc tại trụ. Vui lòng chờ hoàn tất phiên sạc trước khi gỡ."
          : "Phương tiện đã sạc đầy và đang chờ xác nhận lấy xe. Vui lòng bấm 'Xác nhận đã lấy xe' trước khi gỡ.",
      );
      error.status = 409;
      throw error;
    }
    const activeReservation = await client.query(
      `SELECT id, resource_kind FROM reservations
       WHERE owned_vehicle_id = $1 AND status IN ('held', 'queued')
       FOR UPDATE`,
      [vehicleId],
    );
    if (activeReservation.rowCount) {
      const kindLabel = activeReservation.rows[0].resource_kind === "charging" ? "trụ sạc" : "ô đỗ";
      const error = new Error(`Phương tiện này đang có lượt đặt ${kindLabel} tại Hub. Vui lòng hủy hoặc hoàn tất lượt đặt trước khi gỡ.`);
      error.status = 409;
      throw error;
    }
    await client.query("DELETE FROM charging_sessions WHERE owned_vehicle_id = $1", [vehicleId]);
    await client.query("DELETE FROM owned_vehicles WHERE id = $1 AND user_id = $2", [vehicleId, userId]);
    await client.query("COMMIT");
    return {
      id: vehicle.rows[0].id,
      deviceId: vehicle.rows[0].device_id,
      name: vehicle.rows[0].name,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

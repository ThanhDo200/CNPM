import { pool } from "../db/pool.js";
import {
  divertTripForCharging,
  divertVehicleToCharge,
  findChargingRecommendation,
  promoteReservationQueues,
  reportVehicleBreakdown,
} from "./business.service.js";
import {
  ensureFleetVehicleCharging,
  scheduleChargingQueues,
} from "./charging.service.js";

const VEHICLE_ID = /^EB-\d{3}$/;

export async function acceptTelemetry(vehicleId, payload) {
  if (!VEHICLE_ID.test(vehicleId)
    || !Number.isFinite(payload?.latitude) || payload.latitude < -90 || payload.latitude > 90
    || !Number.isFinite(payload?.longitude) || payload.longitude < -180 || payload.longitude > 180
    || !Number.isInteger(payload?.battery) || payload.battery < 0 || payload.battery > 100) {
    throw new TypeError("Invalid vehicle telemetry payload.");
  }

  const client = await pool.connect();
  let becameReady = false;
  let becameStationedLowBattery = false;
  let activeTripToDivertId = null;
  let shouldDivertTransit = false;
  let shouldTriggerOutOfBattery = false;
  let explicitBreakdownType = null;
  let effectiveLat = payload.latitude;
  let effectiveLng = payload.longitude;

  try {
    await client.query("BEGIN");
    const vehicle = await client.query(
      `SELECT v.id, v.hub_id, v.latitude, v.longitude, v.status, v.battery, v.battery_capacity_kwh,
              h.latitude AS hub_lat, h.longitude AS hub_lng
       FROM vehicles v
       LEFT JOIN hubs h ON h.id = v.hub_id
       WHERE v.id = $1
       FOR UPDATE OF v`,
      [vehicleId],
    );
    if (!vehicle.rowCount) {
      await client.query("ROLLBACK");
      return false;
    }
    const vehRow = vehicle.rows[0];
    const previousStatus = vehRow.status;
    const previousBattery = Number(vehRow.battery);
    const previouslyEligible = previousStatus === "ready" && previousBattery > 50;

    // Không cho nhịp standby tĩnh (inMotion = false) từ iot-simulator ghi đè tọa độ thật của xe đã đổi Hub / đang đi
    if (payload.inMotion === false) {
      if (vehRow.hub_id && !["in_use", "in_transit"].includes(previousStatus)
        && vehRow.hub_lat !== null && vehRow.hub_lng !== null) {
        effectiveLat = Number(vehRow.hub_lat);
        effectiveLng = Number(vehRow.hub_lng);
      } else if (vehRow.latitude !== null && vehRow.longitude !== null) {
        effectiveLat = Number(vehRow.latitude);
        effectiveLng = Number(vehRow.longitude);
      }
    }

    await client.query(
      `INSERT INTO vehicle_telemetry (vehicle_id, latitude, longitude, battery)
       VALUES ($1, $2, $3, $4)`,
      [vehicleId, effectiveLat, effectiveLng, payload.battery],
    );
    await client.query(
      `UPDATE vehicles SET latitude = $2, longitude = $3, battery = $4,
       status = CASE
         WHEN status IN ('reserved', 'in_use', 'in_transit', 'charging', 'maintenance', 'offline') THEN status
         WHEN $4 < 20 THEN 'low_battery'
         ELSE 'ready'
       END,
       updated_at = now()
       WHERE id = $1`,
      [vehicleId, effectiveLat, effectiveLng, payload.battery],
    );

    const newStatus = ["reserved", "in_use", "in_transit", "charging", "maintenance", "offline"].includes(previousStatus)
      ? previousStatus
      : (payload.battery < 20 ? "low_battery" : "ready");
    const nowEligible = newStatus === "ready" && payload.battery > 50;
    becameReady = !previouslyEligible && nowEligible;

    // Nếu xe tại Hub vừa chuyển sang low_battery (< 20%), tự động xếp hàng vào trụ sạc thông minh
    if (newStatus === "low_battery" && previousStatus !== "low_battery" && vehRow.hub_id) {
      await ensureFleetVehicleCharging(client, {
        hubId: vehRow.hub_id,
        vehicleId,
        battery: payload.battery,
        capacity: vehRow.battery_capacity_kwh,
        urgent: false,
      });
      becameStationedLowBattery = true;
    }

    // Kiểm tra sự cố báo hỏng trực tiếp qua gói tin telemetry (nếu thiết bị IoT gửi cờ fault / status = 'broken')
    if (previousStatus !== "maintenance" && (payload.fault || payload.status === "broken" || payload.status === "broken_midroute")) {
      explicitBreakdownType = payload.breakdownType === "to_hub" || payload.status === "broken" ? "to_hub" : "midroute";
    } else if (payload.battery === 0 && ["in_use", "in_transit"].includes(previousStatus)) {
      // Cạn sạch pin 0% khi đang chạy trên đường
      shouldTriggerOutOfBattery = true;
    } else if (payload.battery > 0 && payload.battery < 20) {
      if (previousStatus === "in_use") {
        const tripCheck = await client.query(
          `SELECT id FROM trips
           WHERE vehicle_id = $1 AND ended_at IS NULL AND NOT charging_requested
           LIMIT 1`,
          [vehicleId],
        );
        if (tripCheck.rowCount) {
          activeTripToDivertId = tripCheck.rows[0].id;
        }
      } else if (previousStatus === "in_transit") {
        const dspCheck = await client.query(
          `SELECT d.destination_hub_id, h.free_chargers
           FROM dispatch_orders d
           JOIN dispatch_vehicles dv ON dv.dispatch_id = d.id
           JOIN hubs h ON h.id = d.destination_hub_id
           WHERE dv.vehicle_id = $1 AND d.status = 'approved'
           ORDER BY d.created_at DESC LIMIT 1`,
          [vehicleId],
        );
        if (dspCheck.rowCount && Number(dspCheck.rows[0].free_chargers) < 1) {
          shouldDivertTransit = true;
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

  if (becameReady) {
    await promoteReservationQueues().catch(() => {});
  }
  if (becameStationedLowBattery) {
    await scheduleChargingQueues().catch(() => {});
  }
  if (explicitBreakdownType) {
    await reportVehicleBreakdown(null, vehicleId, {
      breakdownType: explicitBreakdownType,
      description: typeof payload.faultReason === "string" ? payload.faultReason : "Thiết bị IoT phát cảnh báo lỗi phần cứng trên lộ trình",
    }).catch(() => {});
  } else if (shouldTriggerOutOfBattery) {
    await reportVehicleBreakdown(null, vehicleId, {
      breakdownType: "midroute",
      isOutOfBattery: true,
    }).catch(() => {});
  } else if (activeTripToDivertId) {
    await divertTripForCharging(activeTripToDivertId, {
      currentBattery: payload.battery,
      autoTriggered: true,
    }).catch(() => {});
  } else if (shouldDivertTransit) {
    const rec = await findChargingRecommendation({
      latitude: effectiveLat,
      longitude: effectiveLng,
    }).catch(() => null);
    if (rec?.hub?.id) {
      await divertVehicleToCharge(vehicleId, {
        targetHubId: rec.hub.id,
        autoTriggered: true,
      }).catch(() => {});
    }
  }
  return true;
}

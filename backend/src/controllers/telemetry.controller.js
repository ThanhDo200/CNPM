import { pool } from "../db/pool.js";
import { promoteReservationQueues } from "../services/business.service.js";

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
  try {
    await client.query("BEGIN");
    const vehicle = await client.query("SELECT id, status, battery FROM vehicles WHERE id = $1 FOR UPDATE", [vehicleId]);
    if (!vehicle.rowCount) {
      await client.query("ROLLBACK");
      return false;
    }
    const previousStatus = vehicle.rows[0].status;
    const previousBattery = Number(vehicle.rows[0].battery);
    const previouslyEligible = previousStatus === "ready" && previousBattery > 50;

    await client.query(
      `INSERT INTO vehicle_telemetry (vehicle_id, latitude, longitude, battery)
       VALUES ($1, $2, $3, $4)`,
      [vehicleId, payload.latitude, payload.longitude, payload.battery],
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
      [vehicleId, payload.latitude, payload.longitude, payload.battery],
    );
    await client.query("COMMIT");

    const newStatus = ['reserved', 'in_use', 'in_transit', 'charging', 'maintenance', 'offline'].includes(previousStatus)
      ? previousStatus
      : (payload.battery < 20 ? 'low_battery' : 'ready');
    const nowEligible = newStatus === 'ready' && payload.battery > 50;
    becameReady = !previouslyEligible && nowEligible;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
  if (becameReady) await promoteReservationQueues();
  return true;
}

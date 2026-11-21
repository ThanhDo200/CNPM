import { z } from "zod";
import { randomUUID } from "node:crypto";
import {
  approveDispatch,
  cancelReservation,
  completeDispatch,
  completeReservation,
  completeTrip,
  createDemoTrustCredit,
  createDispatch,
  createIncident,
  createReservation,
  findChargingRecommendation,
  getStudentState,
  listDispatches,
  listIncidents,
  listOperatorVehicles,
  listWalletTransactions,
  rejectDispatch,
  startTrip,
  updateIncidentStatus,
} from "../services/business.service.js";
import { pool } from "../db/pool.js";
import { queueTripCharging } from "../services/charging.service.js";

const reservationSchema = z.object({
  hubId: z.string().min(1).max(40),
  kind: z.enum(["vehicle", "parking", "charging"]),
  destinationHubId: z.string().min(1).max(40).optional(),
  ownedVehicleId: z.string().uuid().optional(),
});
const idSchema = z.string().uuid();
const trustCreditSchema = z.object({
  amountVnd: z.number().int().min(1000).max(200_000_000),
});
const incidentSchema = z.object({
  description: z.string().trim().max(500).optional().default(""),
  breakdownType: z.enum(["midroute", "to_hub"]).optional().default("midroute"),
});
const dispatchSchema = z.object({
  sourceHubId: z.string().min(1).max(40),
  destinationHubId: z.string().min(1).max(40),
  quantity: z.number().int().min(1).max(12),
  autoApprove: z.boolean().optional(),
});
const rejectDispatchSchema = z.object({
  reason: z.string().trim().max(300).optional().default("Operator từ chối đề xuất điều phối"),
});
const incidentStatusSchema = z.object({
  status: z.enum(["in-progress", "resolved"]),
});

function respondError(res, error) {
  if (error.status) return res.status(error.status).json({ error: error.message });
  throw error;
}

export async function studentState(req, res, next) {
  try {
    res.json(await getStudentState(req.user.id));
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function reserve(req, res, next) {
  const parsed = reservationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Thông tin đặt chỗ không hợp lệ." });
  try {
    res.status(201).json({ reservation: await createReservation(req.user.id, parsed.data) });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function cancelReservationRequest(req, res, next) {
  if (!idSchema.safeParse(req.params.id).success) return res.status(400).json({ error: "Mã đặt chỗ không hợp lệ." });
  try {
    await cancelReservation(req.user.id, req.params.id);
    res.status(204).end();
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function completeReservationRequest(req, res, next) {
  if (!idSchema.safeParse(req.params.id).success) return res.status(400).json({ error: "Mã đặt chỗ không hợp lệ." });
  try {
    res.json(await completeReservation(req.user.id, req.params.id));
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function createTrip(req, res, next) {
  const parsed = z.object({
    reservationId: idSchema,
    destinationHubId: z.string().min(1).max(40).optional(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Mã đặt xe không hợp lệ." });
  try {
    res.status(201).json({
      tripId: await startTrip(req.user.id, parsed.data.reservationId, parsed.data.destinationHubId),
    });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function endTrip(req, res, next) {
  if (!idSchema.safeParse(req.params.id).success) return res.status(400).json({ error: "Mã chuyến đi không hợp lệ." });
  try {
    res.json(await completeTrip(req.user.id, req.params.id));
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function simulateTripBattery(req, res, next) {
  if (!idSchema.safeParse(req.params.id).success) return res.status(400).json({ error: "Mã chuyến đi không hợp lệ." });
  try {
    const result = await pool.query(
      `UPDATE trips SET demo_low_battery = true
       WHERE id = $1 AND user_id = $2 AND ended_at IS NULL
       RETURNING id`,
      [req.params.id, req.user.id],
    );
    if (!result.rowCount) return res.status(404).json({ error: "Không tìm thấy chuyến đi đang hoạt động." });
    res.json({ battery: 18, demoOnly: true });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function requestTripCharging(req, res, next) {
  if (!idSchema.safeParse(req.params.id).success) return res.status(400).json({ error: "Mã chuyến đi không hợp lệ." });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE trips t SET charging_requested = true
       FROM vehicles v
       WHERE t.id = $1 AND t.user_id = $2 AND t.ended_at IS NULL
         AND NOT t.charging_requested AND v.id = t.vehicle_id
         AND (t.demo_low_battery OR v.battery < 20)
       RETURNING t.vehicle_id, t.destination_hub_id, t.destination_parking_held,
         v.latitude, v.longitude,
         CASE WHEN t.demo_low_battery THEN 18 ELSE v.battery END AS battery,
         v.battery_capacity_kwh`,
      [req.params.id, req.user.id],
    );
    if (!result.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Chuyến đi không hoạt động, pin chưa thấp hoặc yêu cầu sạc đã được gửi." });
    }
    const {
      vehicle_id: vehicleId,
      destination_hub_id: currentDestHubId,
      destination_parking_held: destParkingHeld,
      latitude,
      longitude,
      battery,
      battery_capacity_kwh: capacity,
    } = result.rows[0];

    const recommendation = await findChargingRecommendation({
      latitude: latitude === null ? null : Number(latitude),
      longitude: longitude === null ? null : Number(longitude),
    });
    const targetHubId = recommendation?.hub?.id || currentDestHubId;
    const targetHubName = recommendation?.hub?.name || targetHubId;

    if (targetHubId !== currentDestHubId) {
      if (destParkingHeld && currentDestHubId) {
        await client.query("UPDATE hubs SET free_parking = free_parking + 1 WHERE id = $1", [currentDestHubId]);
      }
      await client.query(
        "UPDATE trips SET destination_hub_id = $2, destination_parking_held = false WHERE id = $1",
        [req.params.id, targetHubId],
      );
    }

    await queueTripCharging(client, {
      userId: req.user.id,
      vehicleId,
      hubId: targetHubId,
      battery,
      capacity,
    });
    await client.query(
      `INSERT INTO incidents (incident_code, user_id, vehicle_id, hub_id, title, description, location, severity)
       VALUES ($1, $2, $3, $4, $5, 'Yêu cầu hỗ trợ sạc khẩn cấp trong chuyến đi.', $6, 'warning')`,
      [`CHG-${randomUUID()}`, req.user.id, vehicleId, targetHubId, `Yêu cầu sạc cho ${vehicleId}`, targetHubName],
    );
    await client.query("COMMIT");
    res.status(201).json({
      message: `Đã giữ lịch sạc ưu tiên tại ${targetHubName} và cập nhật đích đến chuyến đi.`,
      hubId: targetHubId,
      hubName: targetHubName,
    });
  } catch (error) {
    await client.query("ROLLBACK");
    next(error);
  } finally {
    client.release();
  }
}

export async function createTrustCredit(req, res, next) {
  const parsed = trustCreditSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Nhập số tiền từ 1.000đ đến 200.000.000đ." });
  try {
    res.status(201).json(await createDemoTrustCredit(req.user.id, parsed.data.amountVnd));
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function walletHistory(req, res, next) {
  try {
    res.json({ transactions: await listWalletTransactions(req.user.id) });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function reportIncident(req, res, next) {
  const parsed = incidentSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: "Thông tin báo sự cố không hợp lệ." });
  try {
    res.status(201).json({
      incident: await createIncident(req.user.id, {
        description: parsed.data.description,
        breakdownType: parsed.data.breakdownType,
      }),
    });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function getIncidents(_req, res, next) {
  try {
    res.json({ incidents: await listIncidents() });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function setIncidentStatus(req, res, next) {
  const parsed = incidentStatusSchema.safeParse(req.body);
  if (!idSchema.safeParse(req.params.id).success || !parsed.success) {
    return res.status(400).json({ error: "Thông tin cập nhật sự cố không hợp lệ." });
  }
  try {
    res.json({ incident: await updateIncidentStatus(req.user.id, req.params.id, parsed.data.status) });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function getDispatches(_req, res, next) {
  try {
    res.json({ dispatches: await listDispatches() });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function postDispatch(req, res, next) {
  const parsed = dispatchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Thông tin điều phối không hợp lệ." });
  try {
    res.status(201).json({ dispatch: await createDispatch(req.user.id, parsed.data) });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function approveDispatchRequest(req, res, next) {
  if (!idSchema.safeParse(req.params.id).success) return res.status(400).json({ error: "Mã điều phối không hợp lệ." });
  try {
    res.json({ dispatch: await approveDispatch(req.params.id, req.user.id) });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function rejectDispatchRequest(req, res, next) {
  const parsed = rejectDispatchSchema.safeParse(req.body || {});
  if (!idSchema.safeParse(req.params.id).success || !parsed.success) {
    return res.status(400).json({ error: "Mã điều phối không hợp lệ." });
  }
  try {
    res.json({ dispatch: await rejectDispatch(req.params.id, req.user.id, parsed.data.reason) });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function completeDispatchRequest(req, res, next) {
  if (!idSchema.safeParse(req.params.id).success) return res.status(400).json({ error: "Mã điều phối không hợp lệ." });
  try {
    res.json({ dispatch: await completeDispatch(req.params.id) });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function getOperatorVehicles(_req, res, next) {
  try {
    res.json({ vehicles: await listOperatorVehicles() });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

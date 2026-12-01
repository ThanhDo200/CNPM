import { z } from "zod";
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
  divertTripForCharging,
  divertVehicleToCharge,
  getStudentState,
  listDispatches,
  listIncidents,
  listOperatorVehicles,
  listWalletTransactions,
  rejectDispatch,
  reportVehicleBreakdown,
  startTrip,
  updateIncidentStatus,
} from "../services/business.service.js";
import { pool } from "../db/pool.js";

const reservationSchema = z.object({
  hubId: z.string().min(1).max(40),
  kind: z.enum(["vehicle", "parking", "charging"]),
  destinationHubId: z.string().min(1).max(40).optional(),
  ownedVehicleId: z.string().uuid().optional(),
});
const idSchema = z.string().uuid();
const vehicleCodeSchema = z.string().trim().min(1).max(30);
const trustCreditSchema = z.object({
  amountVnd: z.number().int().min(1000).max(200_000_000),
});
const incidentSchema = z.object({
  description: z.string().trim().max(500).optional().default(""),
  breakdownType: z.enum(["midroute", "to_hub"]).optional().default("midroute"),
  vehicleId: z.string().trim().min(1).max(30).optional(),
});
const divertChargingSchema = z.object({
  targetHubId: z.string().trim().min(1).max(40).optional(),
});
const dispatchSchema = z.object({
  sourceHubId: z.string().min(1).max(40),
  destinationHubId: z.string().min(1).max(40),
  quantity: z.number().int().min(1).max(34),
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
  const parsed = divertChargingSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: "Thông tin Hub sạc không hợp lệ." });
  try {
    const result = await divertTripForCharging(req.params.id, {
      userId: req.user.id,
      preferredHubId: parsed.data.targetHubId || null,
    });
    res.status(201).json(result);
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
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
        vehicleId: parsed.data.vehicleId,
      }),
    });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function postOperatorVehicleBreakdown(req, res, next) {
  const parsedId = vehicleCodeSchema.safeParse(req.params.id);
  const parsedBody = z.object({
    breakdownType: z.enum(["midroute", "to_hub"]).optional().default("midroute"),
    description: z.string().trim().max(500).optional().default(""),
    isOutOfBattery: z.boolean().optional().default(false),
  }).safeParse(req.body || {});
  if (!parsedId.success || !parsedBody.success) {
    return res.status(400).json({ error: "Thông tin báo hỏng phương tiện không hợp lệ." });
  }
  try {
    const incident = await reportVehicleBreakdown(req.user.id, parsedId.data, parsedBody.data);
    res.status(201).json({ incident });
  } catch (error) {
    try { respondError(res, error); } catch (unhandled) { next(unhandled); }
  }
}

export async function postOperatorVehicleDivertCharging(req, res, next) {
  const parsedId = vehicleCodeSchema.safeParse(req.params.id);
  const parsedBody = divertChargingSchema.safeParse(req.body || {});
  if (!parsedId.success || !parsedBody.success) {
    return res.status(400).json({ error: "Thông tin chuyển hướng sạc phương tiện không hợp lệ." });
  }
  try {
    const result = await divertVehicleToCharge(parsedId.data, {
      operatorId: req.user.id,
      targetHubId: parsedBody.data.targetHubId || null,
    });
    res.json(result);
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

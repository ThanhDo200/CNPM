import { z } from "zod";
import {
  deleteOwnedVehicle,
  listOwnedVehicles,
  registerOwnedVehicle,
  requestOwnedVehicleCharging,
  acceptOwnedVehicleTelemetry,
  pickupOwnedVehicle,
  updateOwnedVehicleLocation,
} from "../services/charging.service.js";

const vehicleSchema = z.object({
  name: z.string().trim().min(2).max(60),
});
const vehicleLocationSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  battery: z.number().int().min(0).max(100).optional(),
});
const idSchema = z.string().uuid();

export async function getOwnedVehicles(req, res, next) {
  try {
    res.json({ vehicles: await listOwnedVehicles(req.user.id) });
  } catch (error) {
    next(error);
  }
}

export async function postOwnedVehicle(req, res, next) {
  const parsed = vehicleSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Thông tin phương tiện chưa hợp lệ." });
  try {
    res.status(201).json(await registerOwnedVehicle(req.user.id, parsed.data));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
}

export async function postOwnedVehicleCharging(req, res, next) {
  if (!idSchema.safeParse(req.params.id).success) {
    return res.status(400).json({ error: "Mã phương tiện không hợp lệ." });
  }
  try {
    res.status(201).json(
      await requestOwnedVehicleCharging(req.user.id, req.params.id),
    );
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
}

export async function postOwnedVehicleTelemetry(req, res, next) {
  const deviceId = z.string().regex(/^HV-[A-F0-9]{32}$/).safeParse(req.params.deviceId);
  if (!deviceId.success) return res.status(400).json({ error: "Mã thiết bị không hợp lệ." });
  const authorization = req.get("authorization") || "";
  const token = /^Bearer ([A-Za-z0-9_-]{30,})$/.exec(authorization)?.[1];
  if (!token) return res.status(401).json({ error: "Thiếu token thiết bị hợp lệ." });
  try {
    const accepted = await acceptOwnedVehicleTelemetry(deviceId.data, {
      ...req.body,
      deviceToken: token,
    });
    if (!accepted) return res.status(404).json({ error: "Không tìm thấy thiết bị IoT đã đăng ký." });
    res.status(204).end();
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
}

export async function postPickupOwnedVehicle(req, res, next) {
  if (!idSchema.safeParse(req.params.id).success) {
    return res.status(400).json({ error: "Mã phương tiện không hợp lệ." });
  }
  try {
    await pickupOwnedVehicle(req.user.id, req.params.id);
    res.json({ success: true, message: "Đã xác nhận lấy xe cá nhân khỏi trụ sạc." });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
}

export async function deleteOwnedVehicleRequest(req, res, next) {
  if (!idSchema.safeParse(req.params.id).success) {
    return res.status(400).json({ error: "Mã phương tiện không hợp lệ." });
  }
  try {
    const deleted = await deleteOwnedVehicle(req.user.id, req.params.id);
    res.json({ deleted });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
}

export async function postOwnedVehicleLocation(req, res, next) {
  if (!idSchema.safeParse(req.params.id).success) {
    return res.status(400).json({ error: "Mã phương tiện không hợp lệ." });
  }
  const parsed = vehicleLocationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Tọa độ GPS hoặc mức pin không hợp lệ." });
  }
  try {
    const vehicle = await updateOwnedVehicleLocation(req.user.id, req.params.id, parsed.data);
    res.json({ vehicle });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message });
    next(error);
  }
}

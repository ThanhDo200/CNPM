import { pool } from "../db/pool.js";
import { z } from "zod";
import { nearestHubs, shortestRoadPath } from "../services/routing.service.js";

const positionSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
const roadRouteSchema = z.union([
  z.object({
    origin: positionSchema,
    destinationHubId: z.string().min(1).max(40),
  }),
  z.object({
    originHubId: z.string().min(1).max(40),
    destinationHubId: z.string().min(1).max(40),
  }),
]);

export async function listHubs(req, res, next) {
  try {
    const result = await pool.query(
      `SELECT h.id, h.name, h.area, h.latitude, h.longitude,
        h.free_parking, h.free_chargers,
        count(v.id) FILTER (WHERE v.status = 'ready' AND v.battery > 50)::int AS available_vehicles,
        count(v.id)::int AS total_vehicles
       FROM hubs h
       LEFT JOIN vehicles v ON v.hub_id = h.id
       GROUP BY h.id
       ORDER BY h.name`,
    );
    res.json({ hubs: result.rows });
  } catch (error) {
    next(error);
  }
}

export async function recommendRoute(req, res, next) {
  const latitude = Number(req.body?.latitude);
  const longitude = Number(req.body?.longitude);
  const resource = req.body?.resource ?? "vehicle";
  const destinationHubId = req.body?.destinationHubId;

  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || !Number.isFinite(longitude) || longitude < -180 || longitude > 180
    || !["vehicle", "parking", "charging"].includes(resource)
    || (destinationHubId !== undefined && typeof destinationHubId !== "string")) {
    return res.status(400).json({ error: "Tọa độ hoặc nhu cầu tìm Hub không hợp lệ." });
  }

  try {
    const hubsResult = await pool.query(
      `SELECT h.id, h.name, h.area, h.latitude, h.longitude,
        h.free_parking, h.free_chargers,
        count(v.id) FILTER (WHERE v.status = 'ready' AND v.battery > 50)::int AS available_vehicles,
        count(v.id)::int AS total_vehicles
       FROM hubs h
       LEFT JOIN vehicles v ON v.hub_id = h.id
       GROUP BY h.id`,
    );
    const location = { latitude, longitude };
    const recommendations = nearestHubs(location, hubsResult.rows, resource);
    if (!recommendations.length) return res.status(404).json({ error: "Không có Hub phù hợp đang hoạt động." });

    let networkRoute = null;
    if (destinationHubId) {
      const destination = hubsResult.rows.find((hub) => hub.id === destinationHubId);
      if (!destination) return res.status(404).json({ error: "Không tìm thấy Hub đích." });
      networkRoute = shortestRoadPath(location, {
        latitude: Number(destination.latitude),
        longitude: Number(destination.longitude),
      });
      if (!networkRoute) {
        return res.status(422).json({ error: "Không tìm được đường trong vùng dữ liệu OpenStreetMap hiện có." });
      }
    }

    res.json({
      algorithm: destinationHubId ? "Haversine + Dijkstra (OpenStreetMap)" : "Haversine",
      origin: location,
      nearestHub: recommendations[0],
      alternatives: recommendations.slice(1, 3),
      networkRoute,
      note: destinationHubId
        ? "Lộ trình di chuyển ngắn nhất trên mạng lưới đường nội khu ĐHQG-HCM."
        : "Chọn một Hub đích trên bản đồ để xem lộ trình di chuyển chi tiết.",
    });
  } catch (error) {
    next(error);
  }
}

export async function planRoadRoute(req, res, next) {
  const parsed = roadRouteSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Thông tin điểm đi hoặc điểm đến không hợp lệ." });

  try {
    const request = parsed.data;
    const hubIds = request.originHubId
      ? [request.originHubId, request.destinationHubId]
      : [request.destinationHubId];
    const hubsResult = await pool.query(
      `SELECT id, name, latitude, longitude FROM hubs WHERE id = ANY($1::text[])`,
      [hubIds],
    );
    const destination = hubsResult.rows.find((hub) => hub.id === request.destinationHubId);
    const originHub = request.originHubId
      ? hubsResult.rows.find((hub) => hub.id === request.originHubId)
      : null;
    if (!destination || (request.originHubId && !originHub)) {
      return res.status(404).json({ error: "Không tìm thấy Hub điểm đi hoặc điểm đến." });
    }

    const origin = originHub
      ? { latitude: Number(originHub.latitude), longitude: Number(originHub.longitude) }
      : request.origin;
    const route = shortestRoadPath(origin, {
      latitude: Number(destination.latitude),
      longitude: Number(destination.longitude),
    });
    if (!route) {
      return res.status(422).json({ error: "Không tìm được tuyến trong vùng bản đồ đường hiện có." });
    }

    res.json({
      ...route,
      origin: {
        ...origin,
        hubId: originHub?.id,
        name: originHub?.name ?? "Vị trí hiện tại",
      },
      destination: {
        id: destination.id,
        name: destination.name,
        latitude: Number(destination.latitude),
        longitude: Number(destination.longitude),
      },
    });
  } catch (error) {
    next(error);
  }
}

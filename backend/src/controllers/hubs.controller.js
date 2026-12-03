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

const HUB_INVENTORY_QUERY = `
  WITH stationed AS (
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
  SELECT h.id, h.name, h.area, h.latitude, h.longitude,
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
  LEFT JOIN incoming_res ires ON ires.hub_id = h.id
  ORDER BY h.name
`;

export async function listHubs(req, res, next) {
  try {
    const result = await pool.query(HUB_INVENTORY_QUERY);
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
    const hubsResult = await pool.query(HUB_INVENTORY_QUERY);
    const location = { latitude, longitude };
    const rawRecommendations = nearestHubs(location, hubsResult.rows, resource);
    if (!rawRecommendations.length) return res.status(404).json({ error: "Không có Hub phù hợp đang hoạt động." });

    const stripRoute = ({ roadRoute: _roadRoute, ...hubFields }) => hubFields;
    const topHub = rawRecommendations[0];

    let networkRoute = null;
    if (destinationHubId) {
      const destination = hubsResult.rows.find((hub) => hub.id === destinationHubId);
      if (!destination) return res.status(404).json({ error: "Không tìm thấy Hub đích." });
      const rawRoute = shortestRoadPath(location, {
        latitude: Number(destination.latitude),
        longitude: Number(destination.longitude),
      });
      if (!rawRoute) {
        return res.status(422).json({ error: "Không tìm được đường trong vùng dữ liệu OpenStreetMap hiện có." });
      }
      networkRoute = {
        ...rawRoute,
        origin: { ...location, name: "Vị trí của bạn" },
        destination: {
          id: destination.id,
          name: destination.name,
          latitude: Number(destination.latitude),
          longitude: Number(destination.longitude),
        },
      };
    } else if (topHub.roadRoute) {
      networkRoute = {
        ...topHub.roadRoute,
        origin: { ...location, name: "Vị trí của bạn" },
        destination: {
          id: topHub.id,
          name: topHub.name,
          latitude: Number(topHub.latitude),
          longitude: Number(topHub.longitude),
        },
      };
    }

    const usedDijkstra = topHub.distanceSource === "Dijkstra" || Boolean(networkRoute);
    res.json({
      algorithm: usedDijkstra ? "Dijkstra (OpenStreetMap)" : "Haversine (fallback ngoài bản đồ nội khu)",
      origin: location,
      nearestHub: stripRoute(topHub),
      alternatives: rawRecommendations.slice(1, 3).map(stripRoute),
      networkRoute,
      note: topHub.distanceSource === "Dijkstra"
        ? "Gợi ý theo quãng đường di chuyển thực tế ngắn nhất trên mạng lưới đường ĐHQG-HCM (Dijkstra)."
        : "Vị trí hiện nằm ngoài vùng bản đồ đường nội khu ĐHQG-HCM; tạm ước tính khoảng cách tới Hub gần nhất.",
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

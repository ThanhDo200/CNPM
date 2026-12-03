import { readFileSync } from "node:fs";

const roadNetwork = JSON.parse(
  readFileSync(new URL("../data/campus-road-graph.json", import.meta.url), "utf8"),
);

export function haversineKm(from, to) {
  if (!from || !to
    || from.latitude === null || from.latitude === undefined || !Number.isFinite(Number(from.latitude))
    || from.longitude === null || from.longitude === undefined || !Number.isFinite(Number(from.longitude))
    || to.latitude === null || to.latitude === undefined || !Number.isFinite(Number(to.latitude))
    || to.longitude === null || to.longitude === undefined || !Number.isFinite(Number(to.longitude))) {
    return Infinity;
  }
  const fromLat = Number(from.latitude);
  const fromLng = Number(from.longitude);
  const toLat = Number(to.latitude);
  const toLng = Number(to.longitude);

  const radians = (degrees) => degrees * Math.PI / 180;
  const earthRadiusKm = 6371.0088;
  const latitudeDelta = radians(toLat - fromLat);
  const longitudeDelta = radians(toLng - fromLng);
  const a = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(fromLat))
    * Math.cos(radians(toLat))
    * Math.sin(longitudeDelta / 2) ** 2;
  const boundedA = Math.min(1, Math.max(0, a));
  return earthRadiusKm * 2 * Math.atan2(Math.sqrt(boundedA), Math.sqrt(1 - boundedA));
}

function nearestRoadNode(location, graph) {
  let nearest = null;
  for (let index = 0; index < graph.nodes.length; index += 1) {
    const [latitude, longitude] = graph.nodes[index];
    const distanceKm = haversineKm(location, { latitude, longitude });
    if (!nearest || distanceKm < nearest.distanceKm) nearest = { index, distanceKm };
  }
  return nearest;
}

class MinHeap {
  items = [];

  push(item) {
    this.items.push(item);
    let index = this.items.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.items[parent].distance <= item.distance) break;
      this.items[index] = this.items[parent];
      index = parent;
    }
    this.items[index] = item;
  }

  pop() {
    if (!this.items.length) return null;
    const first = this.items[0];
    const last = this.items.pop();
    if (this.items.length && last) {
      let index = 0;
      while (true) {
        const left = index * 2 + 1;
        const right = left + 1;
        if (left >= this.items.length) break;
        const child = right < this.items.length
          && this.items[right].distance < this.items[left].distance ? right : left;
        if (this.items[child].distance >= last.distance) break;
        this.items[index] = this.items[child];
        index = child;
      }
      this.items[index] = last;
    }
    return first;
  }

  get size() {
    return this.items.length;
  }
}

export function shortestRoadPath(origin, destination, graph = roadNetwork) {
  if (!graph.nodes.length || graph.nodes.length !== graph.edges.length) {
    throw new Error("OpenStreetMap road graph is missing or invalid.");
  }

  const start = nearestRoadNode(origin, graph);
  const end = nearestRoadNode(destination, graph);
  if (!start || !end || start.distanceKm > 0.6 || end.distanceKm > 0.6) return null;

  const distances = new Float64Array(graph.nodes.length).fill(Infinity);
  const previous = new Int32Array(graph.nodes.length).fill(-1);
  const queue = new MinHeap();
  distances[start.index] = 0;
  queue.push({ index: start.index, distance: 0 });

  while (queue.size) {
    const current = queue.pop();
    if (!current || current.distance !== distances[current.index]) continue;
    if (current.index === end.index) break;

    for (const [neighbor, edgeDistance] of graph.edges[current.index]) {
      const candidate = current.distance + edgeDistance;
      if (candidate >= distances[neighbor]) continue;
      distances[neighbor] = candidate;
      previous[neighbor] = current.index;
      queue.push({ index: neighbor, distance: candidate });
    }
  }

  if (!Number.isFinite(distances[end.index])) return null;
  const path = [];
  for (let index = end.index; index !== -1; index = previous[index]) {
    path.push(index);
    if (index === start.index) break;
  }
  if (path[path.length - 1] !== start.index) return null;
  path.reverse();

  const geometry = [{ latitude: origin.latitude, longitude: origin.longitude }];
  for (const index of path) {
    const [latitude, longitude] = graph.nodes[index];
    const point = { latitude, longitude };
    const last = geometry[geometry.length - 1];
    if (haversineKm(last, point) > 0.001) geometry.push(point);
  }
  const last = geometry[geometry.length - 1];
  if (haversineKm(last, destination) > 0.001) {
    geometry.push({ latitude: destination.latitude, longitude: destination.longitude });
  }

  return {
    algorithm: "Dijkstra",
    distanceKm: distances[end.index] + start.distanceKm + end.distanceKm,
    geometry,
    roadNodeCount: path.length,
    source: graph.metadata?.attribution ?? "OpenStreetMap contributors",
    license: graph.metadata?.license ?? "ODbL-1.0",
    bounds: graph.metadata?.bounds,
  };
}

export function roadDistanceOrFallback(origin, destination, graph = roadNetwork) {
  if (!origin || !destination
    || origin.latitude === null || origin.latitude === undefined || !Number.isFinite(Number(origin.latitude))
    || origin.longitude === null || origin.longitude === undefined || !Number.isFinite(Number(origin.longitude))
    || destination.latitude === null || destination.latitude === undefined || !Number.isFinite(Number(destination.latitude))
    || destination.longitude === null || destination.longitude === undefined || !Number.isFinite(Number(destination.longitude))) {
    return { distanceKm: Infinity, distanceSource: "unavailable", route: null };
  }
  const cleanOrigin = { latitude: Number(origin.latitude), longitude: Number(origin.longitude) };
  const cleanDest = { latitude: Number(destination.latitude), longitude: Number(destination.longitude) };
  const route = shortestRoadPath(cleanOrigin, cleanDest, graph);
  if (route && Number.isFinite(route.distanceKm)) {
    return {
      distanceKm: route.distanceKm,
      distanceSource: "Dijkstra",
      route,
    };
  }
  return {
    distanceKm: haversineKm(cleanOrigin, cleanDest),
    distanceSource: "Haversine",
    route: null,
  };
}

export function nearestHubs(location, hubs, resource, graph = roadNetwork) {
  if (!location
    || location.latitude === null || location.latitude === undefined || !Number.isFinite(Number(location.latitude))
    || location.longitude === null || location.longitude === undefined || !Number.isFinite(Number(location.longitude))) {
    return [];
  }
  const inventoryColumn = {
    vehicle: "available_vehicles",
    parking: "free_parking",
    charging: "free_chargers",
  }[resource];

  if (!inventoryColumn) throw new RangeError("Unsupported resource type.");
  return hubs
    .filter((hub) => hub[inventoryColumn] > 0
      && hub.latitude !== null && hub.latitude !== undefined && Number.isFinite(Number(hub.latitude))
      && hub.longitude !== null && hub.longitude !== undefined && Number.isFinite(Number(hub.longitude)))
    .map((hub) => {
      const roadInfo = roadDistanceOrFallback(location, hub, graph);
      return {
        ...hub,
        distanceKm: roadInfo.distanceKm,
        distanceSource: roadInfo.distanceSource,
        roadRoute: roadInfo.route,
      };
    })
    .sort((left, right) => (
      Number(Boolean(right.roadRoute)) - Number(Boolean(left.roadRoute))
      || left.distanceKm - right.distanceKm
      || String(left.id ?? "").localeCompare(String(right.id ?? ""))
    ));
}

export const shortestHubPath = shortestRoadPath;



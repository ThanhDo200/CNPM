import { hubCapacity, statusForHub, findBestDispatchPlan } from "/shared/ui/hub-card.js";
import { showToast } from "/shared/services/state.service.js";
import { loadLeaflet } from "/shared/services/road-map-ui.service.js";

export const SCENARIOS = [
  {
    id: "metro-rush",
    title: "Cao điểm sáng tại Ga Metro",
    description: "Giờ cao điểm: 12 tài khoản sinh viên cần thuê xe dùng chung từ Ga Metro ĐHQG di chuyển về Khu dịch vụ trung tâm.",
    icon: "bike",
    impact: "Tỷ lệ lấp đầy tại Ga Metro vượt ngưỡng 80%, trong khi Khu dịch vụ trung tâm thiếu hụt phương tiện (< 20%).",
    action: "Điều chuyển 6 xe từ Ga Metro ĐHQG sang Khu dịch vụ trung tâm và giải tỏa áp lực cho trạm.",
    recommendedTransfer: { sourceHubId: "metro", destinationHubId: "services", quantity: 6 },
    defaultSpawn: {
      centerLat: 10.88050,
      centerLng: 106.80120,
      radiusMeters: 360,
      count: 12,
      kind: "rental",
      sourceHubId: "metro",
      targetHubId: "services",
      batteryMin: 65,
      batteryMax: 95,
      trustMin: 85,
      trustMax: 100,
      initialCondition: "moving",
    },
  },
  {
    id: "charger-outage",
    title: "Sự cố trụ sạc & Nhu cầu sạc thông minh",
    description: "50% trụ sạc tại ĐH Bách Khoa ngừng hoạt động, 10 tài khoản xe điện pin yếu (8%–18%) tự động tìm đến trạm cắm sạc.",
    icon: "plug",
    impact: "Công suất sạc tại Khu Đại học Bách Khoa giảm còn 50%, hàng đợi sạc thông minh tự động ưu tiên xe pin thấp.",
    action: "Chuyển hướng phương tiện pin yếu sang Khu dịch vụ trung tâm và điều phối 4 xe đầy pin từ KTX khu A.",
    recommendedTransfer: { sourceHubId: "dorm", destinationHubId: "campus", quantity: 4 },
    defaultSpawn: {
      centerLat: 10.87680,
      centerLng: 106.80200,
      radiusMeters: 400,
      count: 10,
      kind: "charging",
      sourceHubId: "auto",
      targetHubId: "campus",
      batteryMin: 8,
      batteryMax: 18,
      trustMin: 75,
      trustMax: 100,
      initialCondition: "low_battery",
    },
  },
  {
    id: "hub-full",
    title: "Hub kín chỗ & Sự cố phương tiện",
    description: "Điểm đỗ tại Ga Metro chỉ còn 1 ô trống, kèm 12 tài khoản gửi xe cá nhân và xe gặp sự cố hỏng xe / hết pin trên đường.",
    icon: "parking",
    impact: "Tỷ lệ chiếm dụng ô đỗ tại Ga Metro đạt mức tối đa, hệ thống tự động khóa ô khẩn cấp và chuyển hướng xe đến trạm dự phòng.",
    action: "Điều chuyển 6 xe từ Ga Metro ĐHQG về Ký túc xá khu A để giải phóng chỗ đỗ và cử kỹ thuật viên xử lý xe hỏng.",
    recommendedTransfer: { sourceHubId: "metro", destinationHubId: "dorm", quantity: 6 },
    defaultSpawn: {
      centerLat: 10.87820,
      centerLng: 106.80020,
      radiusMeters: 420,
      count: 12,
      kind: "parking",
      sourceHubId: "auto",
      targetHubId: "metro",
      batteryMin: 20,
      batteryMax: 85,
      trustMin: 70,
      trustMax: 100,
      initialCondition: "mixed_incidents",
    },
  },
];

export const sandboxRuntime = {
  initialized: false,
  running: false,
  speedMultiplier: 1,
  tickCount: 0,
  entitySeq: 1,
  dispatchSeq: 1,
  dispatchVehicleSeq: 1,
  selectedScenarioId: null,
  selectedEntityId: null,
  drawMode: true,
  roadGraph: null,
  validRoadNodes: [],
  hubNodeMap: new Map(),
  spawnConfig: {
    count: 10,
    kind: "rental",
    sourceHubId: "auto",
    targetHubId: "auto",
    batteryMin: 55,
    batteryMax: 95,
    trustMin: 80,
    trustMax: 100,
    radiusMeters: 320,
    initialCondition: "moving",
    speedKmh: 18,
  },
  hubs: [],
  entities: [],
  activeDispatches: [],
  spawnZones: [],
  logs: [],
  imbalanceDetected: false,
  lastImbalanceAlertKey: "",
  lastImbalanceAlertTime: 0,
  recommendation: {
    sourceHubId: null,
    sourceName: "",
    sourceCapacity: 0,
    destinationHubId: null,
    destinationName: "",
    destinationCapacity: 0,
    quantity: 0,
    hasImbalance: false,
    predictedSourceCapacity: 0,
    predictedDestinationCapacity: 0,
    reason: "Mạng lưới đang cân bằng an toàn. Vui lòng chọn một kịch bản hoặc phân bố phương tiện trên bản đồ để bắt đầu mô phỏng.",
  },
};

const SANDBOX_TICK_MS = 420;
const DISPATCH_DRAIN_PERCENT_PER_KM = 8.0; // Tham chiếu trực tiếp theo iot-simulator/config.json
const DISPATCH_CONVOY_STAGGER_MS = 2200; // Giãn nhịp xuất phát giữa các xe trong cùng đoàn điều chuyển

let roadGraphPromise;
let sandboxMap;
let sandboxMapElement;
let hubLayerGroup;
let zoneLayerGroup;
let entityLayerGroup;
let dispatchLayerGroup;
let routeLayerGroup;
let dragPreviewCircle;
let dragStartLatLng;
let simulationInterval;
const activeDispatchMarkers = new Map();

async function ensureRoadGraphLoaded() {
  if (sandboxRuntime.roadGraph) return sandboxRuntime.roadGraph;
  if (!roadGraphPromise) {
    roadGraphPromise = fetch("/shared/data/campus-road-graph.json")
      .then((res) => {
        if (!res.ok) throw new Error("Không tải được dữ liệu mạng lưới đường.");
        return res.json();
      })
      .then((graph) => {
        sandboxRuntime.roadGraph = graph;
        indexConnectedRoadNodes(graph);
        return graph;
      })
      .catch((err) => {
        roadGraphPromise = undefined;
        console.error("Lỗi tải đồ thị đường:", err);
        return null;
      });
  }
  return roadGraphPromise;
}

function indexConnectedRoadNodes(graph) {
  if (!graph?.nodes?.length) return;
  const metroCoord = { lat: 10.88140, lng: 106.80160 };
  const metroNode = findNearestGraphNode(metroCoord, graph);
  const reverseEdges = Array.from({ length: graph.nodes.length }, () => []);
  for (let u = 0; u < graph.edges.length; u += 1) {
    for (const [v] of graph.edges[u]) {
      reverseEdges[v].push(u);
    }
  }
  const canReachHubs = new Set([metroNode]);
  const queue = [metroNode];
  while (queue.length) {
    const current = queue.shift();
    for (const prev of reverseEdges[current]) {
      if (!canReachHubs.has(prev)) {
        canReachHubs.add(prev);
        queue.push(prev);
      }
    }
  }
  // Chỉ lấy những nút đường có thể đi tới các Hub và có ít nhất 1 cạnh đi ra
  sandboxRuntime.validRoadNodes = [...canReachHubs].filter(
    (idx) => (graph.edges[idx] || []).some(([nextIdx]) => canReachHubs.has(nextIdx)),
  );
  for (const hub of sandboxRuntime.hubs) {
    sandboxRuntime.hubNodeMap.set(
      hub.id,
      findNearestValidRoadNode({ lat: hub.latitude, lng: hub.longitude }, graph),
    );
  }
}

function findNearestGraphNode(point, graph) {
  let bestIndex = 0;
  let bestDist = Infinity;
  for (let i = 0; i < graph.nodes.length; i += 1) {
    const [lat, lng] = graph.nodes[i];
    const d = haversineMeters(point, { lat, lng });
    if (d < bestDist) {
      bestDist = d;
      bestIndex = i;
    }
  }
  return bestIndex;
}

function findNearestValidRoadNode(point, graph = sandboxRuntime.roadGraph) {
  if (!graph?.nodes?.length) return 0;
  const pool = sandboxRuntime.validRoadNodes.length
    ? sandboxRuntime.validRoadNodes
    : graph.nodes.map((_, i) => i);
  let bestIndex = pool[0];
  let bestDist = Infinity;
  for (const idx of pool) {
    const [lat, lng] = graph.nodes[idx];
    const d = haversineMeters(point, { lat, lng });
    if (d < bestDist) {
      bestDist = d;
      bestIndex = idx;
    }
  }
  return bestIndex;
}

// Thuật toán Dijkstra tìm đường ngắn nhất trên đồ thị đường thực tế OpenStreetMap
function shortestOsmRoadPath(startNodeIndex, endNodeIndex, graph = sandboxRuntime.roadGraph) {
  if (!graph?.nodes?.length) return null;
  if (startNodeIndex === endNodeIndex) {
    const [lat, lng] = graph.nodes[startNodeIndex];
    return { points: [{ lat, lng, nodeIndex: startNodeIndex }], distanceKm: 0.05 };
  }

  const n = graph.nodes.length;
  const distances = new Float64Array(n).fill(Infinity);
  const previous = new Int32Array(n).fill(-1);
  distances[startNodeIndex] = 0;

  // Binary Min-Heap cho Dijkstra
  const heap = [{ index: startNodeIndex, distance: 0 }];
  const pushHeap = (item) => {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p].distance <= item.distance) break;
      heap[i] = heap[p];
      i = p;
    }
    heap[i] = item;
  };
  const popHeap = () => {
    if (!heap.length) return null;
    const top = heap[0];
    const last = heap.pop();
    if (heap.length && last) {
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        if (l >= heap.length) break;
        const c = r < heap.length && heap[r].distance < heap[l].distance ? r : l;
        if (heap[c].distance >= last.distance) break;
        heap[i] = heap[c];
        i = c;
      }
      heap[i] = last;
    }
    return top;
  };

  while (heap.length) {
    const current = popHeap();
    if (!current || current.distance > distances[current.index]) continue;
    if (current.index === endNodeIndex) break;

    for (const [neighbor, edgeKm] of graph.edges[current.index] || []) {
      const candidate = current.distance + edgeKm;
      if (candidate < distances[neighbor]) {
        distances[neighbor] = candidate;
        previous[neighbor] = current.index;
        pushHeap({ index: neighbor, distance: candidate });
      }
    }
  }

  if (!Number.isFinite(distances[endNodeIndex])) return null;
  const nodeChain = [];
  for (let cur = endNodeIndex; cur !== -1; cur = previous[cur]) {
    nodeChain.push(cur);
    if (cur === startNodeIndex) break;
  }
  nodeChain.reverse();
  const points = nodeChain.map((idx) => {
    const [lat, lng] = graph.nodes[idx];
    return { lat, lng, nodeIndex: idx };
  });
  return {
    points,
    distanceKm: Math.max(0.05, Number(distances[endNodeIndex].toFixed(3))),
  };
}

// Chọn một vị trí nằm chính xác trên mặt đường OpenStreetMap bên trong vùng bán kính được chọn
function pickRandomRoadPositionInRadius(centerLat, centerLng, radiusMeters) {
  const graph = sandboxRuntime.roadGraph;
  const center = { lat: centerLat, lng: centerLng };
  if (!graph?.nodes?.length || !sandboxRuntime.validRoadNodes.length) {
    return { lat: centerLat, lng: centerLng, nodeIndex: 0 };
  }

  const validSet = new Set(sandboxRuntime.validRoadNodes);
  const nodesInRadius = [];
  for (const idx of sandboxRuntime.validRoadNodes) {
    const [lat, lng] = graph.nodes[idx];
    const dist = haversineMeters(center, { lat, lng });
    if (dist <= radiusMeters) {
      nodesInRadius.push({ idx, dist });
    }
  }

  // Nếu người dùng kéo vòng tròn trúng giữa Hồ Đá hoặc bãi cỏ không có đường bên trong,
  // tự động lấy các nút đường thực tế gần tâm vùng thả nhất (ven đường quanh hồ)
  let candidatePool = nodesInRadius;
  if (!candidatePool.length) {
    candidatePool = sandboxRuntime.validRoadNodes
      .map((idx) => {
        const [lat, lng] = graph.nodes[idx];
        return { idx, dist: haversineMeters(center, { lat, lng }) };
      })
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 18);
  }

  const chosen = candidatePool[Math.floor(Math.random() * candidatePool.length)];
  const u = chosen.idx;
  const [uLat, uLng] = graph.nodes[u];
  const outgoing = (graph.edges[u] || []).filter(([v]) => validSet.has(v));
  if (!outgoing.length) {
    return { lat: uLat, lng: uLng, nodeIndex: u };
  }
  const [v] = outgoing[Math.floor(Math.random() * outgoing.length)];
  const [vLat, vLng] = graph.nodes[v];
  // Nội suy dọc theo đúng đoạn đường nối từ nút u tới nút v để các xe rải đều trên mặt đường
  const t = Number((0.15 + Math.random() * 0.7).toFixed(2));
  return {
    lat: Number((uLat + (vLat - uLat) * t).toFixed(6)),
    lng: Number((uLng + (vLng - uLng) * t).toFixed(6)),
    nodeIndex: v,
  };
}

function buildRoadRouteForEntity(startPos, destHub) {
  const graph = sandboxRuntime.roadGraph;
  if (!graph?.nodes?.length || !destHub) {
    return {
      points: [
        { lat: startPos.lat, lng: startPos.lng },
        { lat: destHub?.latitude || 10.8768, lng: destHub?.longitude || 106.8031 },
      ],
      distanceKm: 0.8,
    };
  }
  const startNode = Number.isInteger(startPos.nodeIndex)
    ? startPos.nodeIndex
    : findNearestValidRoadNode({ lat: startPos.lat, lng: startPos.lng }, graph);
  let destNode = sandboxRuntime.hubNodeMap.get(destHub.id);
  if (destNode === undefined) {
    destNode = findNearestValidRoadNode({ lat: destHub.latitude, lng: destHub.longitude }, graph);
    sandboxRuntime.hubNodeMap.set(destHub.id, destNode);
  }

  const dijkstraRoute = shortestOsmRoadPath(startNode, destNode, graph);
  if (dijkstraRoute && dijkstraRoute.points.length > 0) {
    const fullPoints = [
      { lat: startPos.lat, lng: startPos.lng, nodeIndex: startNode },
      ...dijkstraRoute.points,
    ];
    return {
      points: fullPoints,
      distanceKm: dijkstraRoute.distanceKm,
    };
  }
  const [dLat, dLng] = graph.nodes[destNode];
  return {
    points: [
      { lat: startPos.lat, lng: startPos.lng, nodeIndex: startNode },
      { lat: dLat, lng: dLng, nodeIndex: destNode },
    ],
    distanceKm: 0.6,
  };
}

// Công thức tính thời gian giữ chỗ / hạn di chuyển động giống hệt tài khoản thật (5 km/h, 10–60 phút)
function estimateDynamicTimeoutMinutes(distanceKm) {
  const minutes = Math.ceil(((Number(distanceKm) || 0.8) / 5) * 60);
  return Math.min(60, Math.max(10, minutes));
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[ch]);
}

function haversineMeters(a, b) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(Math.min(1, s)), Math.sqrt(Math.max(0, 1 - s)));
}

// Tham chiếu theo iot-simulator/src/virtual-vehicle.js: dựng các đoạn đường và nội suy chính xác theo tuyến OpenStreetMap
function buildDispatchPolylineSegments(waypoints) {
  let totalDistanceKm = 0;
  const segments = [];
  for (let i = 0; i < waypoints.length - 1; i += 1) {
    const from = waypoints[i];
    const to = waypoints[i + 1];
    const len = haversineMeters({ lat: from.latitude, lng: from.longitude }, { lat: to.latitude, lng: to.longitude }) / 1000;
    totalDistanceKm += len;
    segments.push({ from, to, len, cum: totalDistanceKm });
  }
  if (totalDistanceKm <= 0) totalDistanceKm = 0.001;
  return { segments, totalDistanceKm };
}

function interpolateAlongPolyline(segments, totalDistanceKm, progress) {
  if (!segments.length) return null;
  if (progress <= 0) return { ...segments[0].from };
  if (progress >= 1) return { ...segments[segments.length - 1].to };
  const targetDist = progress * totalDistanceKm;
  for (const seg of segments) {
    if (targetDist <= seg.cum || seg === segments[segments.length - 1]) {
      const segStartDist = seg.cum - seg.len;
      const segProgress = seg.len > 0 ? Math.min(1, Math.max(0, (targetDist - segStartDist) / seg.len)) : 1;
      return {
        latitude: seg.from.latitude + (seg.to.latitude - seg.from.latitude) * segProgress,
        longitude: seg.from.longitude + (seg.to.longitude - seg.from.longitude) * segProgress,
      };
    }
  }
  return { ...segments[segments.length - 1].to };
}

function randomIntBetween(min, max) {
  const low = Math.min(min, max);
  const high = Math.max(min, max);
  return Math.floor(low + Math.random() * (high - low + 1));
}

function addSandboxLog(message, level = "info") {
  const time = new Date().toLocaleTimeString("vi-VN");
  sandboxRuntime.logs.unshift({ id: `${Date.now()}-${Math.random()}`, time, message, level });
  if (sandboxRuntime.logs.length > 40) sandboxRuntime.logs.length = 40;
}

export function cloneLiveHubsToSandbox(liveHubs) {
  sandboxRuntime.hubs = (liveHubs || []).map((hub) => {
    const baseTotal = Number(hub.stationedBikes ?? hub.totalBikes ?? hub.bikes ?? 8);
    const baseReady = Math.min(baseTotal, Number(hub.dispatchBikes ?? hub.bikes ?? 8));
    const cloned = {
      id: hub.id,
      name: hub.name,
      area: hub.area,
      latitude: Number(hub.latitude || 10.878),
      longitude: Number(hub.longitude || 106.800),
      bikes: baseReady,
      totalBikes: baseTotal,
      parking: Number(hub.parking ?? 8),
      chargers: Number(hub.chargers ?? 4),
      occupiedExtraSlots: 0,
      tone: hub.tone || "mint",
      beforeCapacity: 0,
    };
    cloned.beforeCapacity = hubCapacity(cloned);
    return cloned;
  });
  if (sandboxRuntime.roadGraph) {
    for (const hub of sandboxRuntime.hubs) {
      sandboxRuntime.hubNodeMap.set(
        hub.id,
        findNearestValidRoadNode({ lat: hub.latitude, lng: hub.longitude }, sandboxRuntime.roadGraph),
      );
    }
  }
}

function sandboxRoadDistanceMeters(origin, hub) {
  const graph = sandboxRuntime.roadGraph;
  if (graph?.nodes?.length && hub) {
    const startNode = Number.isInteger(origin?.nodeIndex)
      ? origin.nodeIndex
      : findNearestValidRoadNode({ lat: origin.lat, lng: origin.lng }, graph);
    let destNode = sandboxRuntime.hubNodeMap.get(hub.id);
    if (destNode === undefined) {
      destNode = findNearestValidRoadNode({ lat: hub.latitude, lng: hub.longitude }, graph);
      sandboxRuntime.hubNodeMap.set(hub.id, destNode);
    }
    const route = shortestOsmRoadPath(startNode, destNode, graph);
    if (route && Number.isFinite(route.distanceKm)) {
      const [sLat, sLng] = graph.nodes[startNode];
      const [dLat, dLng] = graph.nodes[destNode];
      const snapMeters = haversineMeters(origin, { lat: sLat, lng: sLng })
        + haversineMeters({ lat: hub.latitude, lng: hub.longitude }, { lat: dLat, lng: dLng });
      return route.distanceKm * 1000 + snapMeters;
    }
  }
  return haversineMeters(origin, { lat: hub.latitude, lng: hub.longitude });
}

function chooseNearestHub(origin) {
  const hubs = sandboxRuntime.hubs;
  if (!hubs.length) return null;
  return hubs
    .slice()
    .sort((a, b) => sandboxRoadDistanceMeters(origin, a) - sandboxRoadDistanceMeters(origin, b))[0];
}

function chooseDifferentHub(originHub) {
  const pool = sandboxRuntime.hubs.filter((h) => h.id !== originHub?.id);
  return pool[Math.floor(Math.random() * pool.length)] || sandboxRuntime.hubs[0];
}

function chooseTargetHub(origin, preferredHubId, condition) {
  const hubs = sandboxRuntime.hubs;
  if (!hubs.length) return null;
  if (condition === "low_battery") {
    const withChargers = hubs.filter((h) => h.chargers > 0);
    const pool = withChargers.length ? withChargers : hubs;
    return pool
      .slice()
      .sort((a, b) => sandboxRoadDistanceMeters(origin, a) - sandboxRoadDistanceMeters(origin, b))[0];
  }
  if (condition === "broken") {
    const withSlots = hubs.filter((h) => h.parking > 0 || h.chargers > 0);
    const pool = withSlots.length ? withSlots : hubs;
    return pool
      .slice()
      .sort((a, b) => sandboxRoadDistanceMeters(origin, a) - sandboxRoadDistanceMeters(origin, b))[0];
  }
  if (preferredHubId && preferredHubId !== "auto") {
    const found = hubs.find((h) => h.id === preferredHubId);
    if (found) return found;
  }
  return hubs[Math.floor(Math.random() * hubs.length)];
}

function compareSandboxChargingPriority(a, b, highDemand) {
  if (Boolean(a.urgent) !== Boolean(b.urgent)) return a.urgent ? -1 : 1;
  const aBat = Number(a.battery);
  const bBat = Number(b.battery);
  const aTarget = highDemand && a.kind === "rental" ? 50 : 100;
  const bTarget = highDemand && b.kind === "rental" ? 50 : 100;
  const aScore = highDemand
    ? Math.max(0, aTarget - aBat) * (Number(a.batteryCapacityKwh) || 0.75)
    : aBat;
  const bScore = highDemand
    ? Math.max(0, bTarget - bBat) * (Number(b.batteryCapacityKwh) || 0.75)
    : bBat;
  if (aScore !== bScore) return aScore - bScore;
  return (a.queueRequestedAt || 0) - (b.queueRequestedAt || 0);
}

function promoteSandboxChargingQueue(hub) {
  if (hub.chargers <= 0) return;
  const queued = sandboxRuntime.entities.filter(
    (e) => e.status === "queued_charging" && e.targetHubId === hub.id,
  );
  if (!queued.length) return;
  const highDemand = hubCapacity(hub) > 70;
  queued.sort((a, b) => compareSandboxChargingPriority(a, b, highDemand));
  const next = queued[0];
  hub.chargers = Math.max(0, hub.chargers - 1);
  next.status = "charging";
  next.serviceName = "Đang sạc tại trụ thông minh";
  addSandboxLog(
    `Hàng đợi sạc tại ${hub.name}: Đôn ${next.accountName} (${next.vehicleCode}, pin ${next.battery}%) vào trụ sạc ưu tiên.`,
    "info",
  );
}

function promoteWaitingBikeQueue(hub) {
  if (hub.bikes <= 0) return;
  const waiting = sandboxRuntime.entities.find(
    (e) => e.status === "waiting_bike" && e.targetHubId === hub.id,
  );
  if (!waiting) return;
  hub.bikes = Math.max(0, hub.bikes - 1);
  hub.totalBikes = Math.max(0, hub.totalBikes - 1);
  hub.parking += 1;

  waiting.status = "moving";
  waiting.phase = "riding_to_dest";
  waiting.vehicleCode = `EB-S${String(randomIntBetween(10, 99))}`;
  waiting.serviceName = "Đang thuê xe điện chung";
  waiting.battery = randomIntBetween(60, 95);
  waiting.targetHubId = waiting.finalTargetHubId || hub.id;
  waiting.targetHubName = waiting.finalTargetHubName || hub.name;

  const destHubObj = sandboxRuntime.hubs.find((h) => h.id === waiting.targetHubId);
  if (destHubObj && destHubObj.parking > 0) {
    destHubObj.parking -= 1;
    waiting.destinationSlotHeld = true;
    waiting.heldSlotKind = "parking";
  }
  const routeObj = buildRoadRouteForEntity(
    { lat: hub.latitude, lng: hub.longitude, nodeIndex: sandboxRuntime.hubNodeMap.get(hub.id) },
    destHubObj || hub,
  );
  waiting.path = routeObj.points;
  waiting.pathIndex = 0;
  waiting.routeDistanceKm = routeObj.distanceKm;
  waiting.expectedDurationMinutes = estimateDynamicTimeoutMinutes(routeObj.distanceKm);

  addSandboxLog(
    `${waiting.accountName} đã nhận được xe ${waiting.vehicleCode} vừa được trả về tại ${hub.name}, tiếp tục hành trình đến ${waiting.targetHubName}.`,
    "info",
  );
}

export function spawnEntitiesInRadius({
  centerLat,
  centerLng,
  radiusMeters = 320,
  count = 10,
  kind = "rental",
  batteryMin = 55,
  batteryMax = 95,
  trustMin = 80,
  trustMax = 100,
  initialCondition = "moving",
  sourceHubId = "auto",
  targetHubId = "auto",
  speedKmh = 18,
}) {
  if (!sandboxRuntime.hubs.length) return [];
  const safeCount = Math.max(1, Math.min(50, Number(count) || 10));
  const safeRadius = Math.max(60, Math.min(1200, Number(radiusMeters) || 320));
  const zoneId = `ZONE-${sandboxRuntime.spawnZones.length + 1}`;
  sandboxRuntime.spawnZones.push({
    id: zoneId,
    lat: centerLat,
    lng: centerLng,
    radiusMeters: safeRadius,
    count: safeCount,
  });
  if (sandboxRuntime.spawnZones.length > 6) sandboxRuntime.spawnZones.shift();

  // Chuẩn hóa loại đối tượng
  const normalizedKind = (kind === "shared_bike" || kind === "pedestrian") ? "rental"
    : (kind === "private_ev") ? "parking"
    : (kind === "charging") ? "charging"
    : (kind === "parking") ? "parking"
    : "rental";

  const created = [];
  for (let i = 0; i < safeCount; i += 1) {
    const seq = sandboxRuntime.entitySeq++;
    const roadPos = pickRandomRoadPositionInRadius(centerLat, centerLng, safeRadius);
    const trustScore = randomIntBetween(trustMin ?? 85, trustMax ?? 100);

    let status = initialCondition;
    if (initialCondition === "mixed_incidents") {
      if (i < 2) status = "broken_midroute";
      else if (i < 4) status = "broken";
      else if (i < 6) status = "out_of_battery";
      else if (i < 8) status = "low_battery";
      else status = "moving";
    }

    let battery = randomIntBetween(batteryMin, batteryMax);
    if (status === "out_of_battery") battery = 0;
    else if (status === "low_battery") battery = randomIntBetween(7, 18);
    else if (battery === 0) status = "out_of_battery";
    else if (battery < 20) status = "low_battery";

    let sHub = null;
    let dHub = null;
    let phase = "moving";
    let vehicleCode = "";
    let serviceName = "";
    let destinationSlotHeld = false;
    let heldSlotKind = null;
    let routeObj = null;

    if (normalizedKind === "rental") {
      // 1. Hub lấy xe (Hub nguồn)
      if (sourceHubId && sourceHubId !== "auto") {
        sHub = sandboxRuntime.hubs.find((h) => h.id === sourceHubId) || sandboxRuntime.hubs[0];
      } else {
        sHub = chooseNearestHub(roadPos);
      }
      // 2. Hub đích (Hub trả xe)
      if (targetHubId && targetHubId !== "auto") {
        dHub = sandboxRuntime.hubs.find((h) => h.id === targetHubId) || chooseDifferentHub(sHub);
      } else {
        dHub = chooseDifferentHub(sHub);
      }

      // Sinh viên ban đầu đi bộ tới Hub nguồn để nhận xe
      phase = "walking_to_source";
      vehicleCode = "ĐI BỘ";
      serviceName = "Đi bộ đến Hub nhận xe";
      routeObj = buildRoadRouteForEntity(roadPos, sHub);
    } else if (normalizedKind === "parking") {
      // Đi xe cá nhân đến gửi tại Hub đích
      phase = "riding_to_dest";
      vehicleCode = `PV-${String(seq).padStart(3, "0")}`;
      serviceName = "Gửi xe cá nhân tại Hub";
      dHub = chooseTargetHub(roadPos, targetHubId, status);
      routeObj = buildRoadRouteForEntity(roadPos, dHub);
    } else {
      // charging: Đi xe điện đến cắm sạc
      phase = "riding_to_dest";
      vehicleCode = `PV-${String(seq).padStart(3, "0")}`;
      serviceName = "Đến Hub cắm sạc";
      dHub = chooseTargetHub(roadPos, targetHubId, "low_battery");
      routeObj = buildRoadRouteForEntity(roadPos, dHub);
    }

    const timeoutMinutes = estimateDynamicTimeoutMinutes(routeObj.distanceKm);

    if (dHub && status === "broken") {
      if (dHub.parking > 0) {
        dHub.parking -= 1;
        destinationSlotHeld = true;
        heldSlotKind = "parking";
      } else if (dHub.chargers > 0) {
        dHub.chargers -= 1;
        destinationSlotHeld = true;
        heldSlotKind = "charger";
      }
    }

    const entity = {
      id: `FA-${String(seq).padStart(3, "0")}`,
      accountName: `sv_sim_${String(seq).padStart(3, "0")}`,
      reservationCode: `HB-S${String(seq).padStart(3, "0")}`,
      vehicleCode,
      kind: normalizedKind,
      phase,
      serviceName,
      trustScore,
      lat: roadPos.lat,
      lng: roadPos.lng,
      currentNodeIndex: roadPos.nodeIndex,
      battery,
      batteryCapacityKwh: Number((0.55 + (seq % 5) * 0.1).toFixed(2)),
      speedKmh: normalizedKind === "rental" && phase === "walking_to_source" ? 8 : (Number(speedKmh) || randomIntBetween(16, 22)),
      status,
      sourceHubId: sHub?.id || null,
      sourceHubName: sHub?.name || null,
      targetHubId: (normalizedKind === "rental" && phase === "walking_to_source") ? sHub?.id : (dHub?.id || "metro"),
      targetHubName: (normalizedKind === "rental" && phase === "walking_to_source") ? sHub?.name : (dHub?.name || "Ga Metro ĐHQG"),
      finalTargetHubId: dHub?.id || "metro",
      finalTargetHubName: dHub?.name || "Ga Metro ĐHQG",
      destinationSlotHeld,
      heldSlotKind,
      routeDistanceKm: routeObj.distanceKm,
      expectedDurationMinutes: timeoutMinutes,
      elapsedTicks: 0,
      path: routeObj.points,
      pathIndex: 0,
      queueRequestedAt: 0,
    };
    sandboxRuntime.entities.unshift(entity);
    created.push(entity);
  }

  if (!sandboxRuntime.selectedEntityId && created.length) {
    sandboxRuntime.selectedEntityId = created[0].id;
  }
  sandboxRuntime.running = true;
  ensureSimulationLoop();

  addSandboxLog(
    `Đã tạo ${safeCount} tài khoản giả lập (${normalizedKind === "rental" ? "Nhu cầu thuê xe chung" : normalizedKind === "parking" ? "Nhu cầu gửi xe cá nhân" : "Nhu cầu sạc pin"}) trên các tuyến đường trong bán kính ${safeRadius}m.`,
    initialCondition === "broken" || initialCondition === "out_of_battery" ? "danger" : "info",
  );
  recalculateSandboxRecommendation();
  syncSandboxLayersAndDOM();
  return created;
}

export async function resetSandboxToCleanState(liveHubs) {
  await ensureRoadGraphLoaded();
  sandboxRuntime.selectedScenarioId = null;
  sandboxRuntime.initialized = true;
  sandboxRuntime.running = false;
  sandboxRuntime.tickCount = 0;
  sandboxRuntime.entitySeq = 1;
  sandboxRuntime.dispatchSeq = 1;
  sandboxRuntime.dispatchVehicleSeq = 1;
  sandboxRuntime.entities = [];
  sandboxRuntime.activeDispatches = [];
  sandboxRuntime.spawnZones = [];
  sandboxRuntime.logs = [];
  sandboxRuntime.selectedEntityId = null;
  if (dispatchLayerGroup) dispatchLayerGroup.clearLayers();
  activeDispatchMarkers.clear();
  cloneLiveHubsToSandbox(liveHubs);
  addSandboxLog("Môi trường Sandbox sẵn sàng: Vui lòng chọn một kịch bản ở trên hoặc quét/kéo thả trên bản đồ để bắt đầu mô phỏng.", "info");
  recalculateSandboxRecommendation();
  syncSandboxLayersAndDOM();
  return sandboxRuntime;
}

export async function loadPresetScenarioIntoSandbox(scenarioId, liveHubs) {
  await ensureRoadGraphLoaded();
  const scenario = SCENARIOS.find((s) => s.id === scenarioId) || SCENARIOS[0];
  sandboxRuntime.selectedScenarioId = scenario.id;
  sandboxRuntime.initialized = true;
  sandboxRuntime.tickCount = 0;
  sandboxRuntime.entitySeq = 1;
  sandboxRuntime.dispatchSeq = 1;
  sandboxRuntime.dispatchVehicleSeq = 1;
  sandboxRuntime.entities = [];
  sandboxRuntime.activeDispatches = [];
  sandboxRuntime.spawnZones = [];
  sandboxRuntime.logs = [];
  if (dispatchLayerGroup) dispatchLayerGroup.clearLayers();
  activeDispatchMarkers.clear();
  cloneLiveHubsToSandbox(liveHubs);

  if (scenario.id === "charger-outage") {
    const campus = sandboxRuntime.hubs.find((h) => h.id === "campus");
    if (campus) {
      campus.chargers = Math.max(1, Math.floor(campus.chargers / 2));
      addSandboxLog(`Kịch bản: Giả lập ngưng hoạt động 50% trụ sạc tại ${campus.name}.`, "warning");
    }
  } else if (scenario.id === "hub-full") {
    const metro = sandboxRuntime.hubs.find((h) => h.id === "metro");
    if (metro) {
      metro.parking = 1;
      metro.totalBikes = 19;
      metro.bikes = 19;
      addSandboxLog(`Kịch bản: Điểm đỗ tại ${metro.name} chỉ còn 1 ô trống duy nhất.`, "danger");
    }
  } else if (scenario.id === "metro-rush") {
    const metro = sandboxRuntime.hubs.find((h) => h.id === "metro");
    const services = sandboxRuntime.hubs.find((h) => h.id === "services");
    if (metro) {
      metro.totalBikes = 18;
      metro.bikes = 18;
      metro.parking = 2;
      metro.chargers = 2;
    }
    if (services) {
      services.totalBikes = 2;
      services.bikes = 2;
      services.parking = 11;
      services.chargers = 4;
    }
    addSandboxLog("Kịch bản: Cao điểm sáng tại Ga Metro ĐHQG (tải 90%), 12 sinh viên mượn xe di chuyển về Khu dịch vụ trung tâm (tải 15%).", "info");
  }

  const sp = scenario.defaultSpawn;
  spawnEntitiesInRadius({
    centerLat: sp.centerLat,
    centerLng: sp.centerLng,
    radiusMeters: sp.radiusMeters,
    count: sp.count,
    kind: sp.kind,
    batteryMin: sp.batteryMin,
    batteryMax: sp.batteryMax,
    trustMin: sp.trustMin,
    trustMax: sp.trustMax,
    initialCondition: sp.initialCondition,
    sourceHubId: sp.sourceHubId || "auto",
    targetHubId: sp.targetHubId || "auto",
    speedKmh: 20,
  });

  sandboxRuntime.running = true;
  ensureSimulationLoop();
  return sandboxRuntime;
}

export function runIsolatedSandboxSimulation(scenarioId, liveHubs) {
  if (!sandboxRuntime.initialized || sandboxRuntime.selectedScenarioId !== scenarioId) {
    loadPresetScenarioIntoSandbox(scenarioId, liveHubs);
  }
  const { byHubId } = computeSandboxHubMetrics();
  return {
    scenarioId: sandboxRuntime.selectedScenarioId,
    timestamp: new Date().toLocaleTimeString("vi-VN"),
    simulatedHubs: sandboxRuntime.hubs.map((h) => ({
      ...h,
      simulatedCapacity: byHubId.get(h.id)?.cap ?? hubCapacity(h),
    })),
    recommendation: sandboxRuntime.recommendation,
  };
}

function releaseEntityHeldSlot(entity) {
  if (!entity.destinationSlotHeld) return;
  const oldHub = sandboxRuntime.hubs.find((h) => h.id === entity.targetHubId);
  if (oldHub) {
    if (entity.heldSlotKind === "charger") oldHub.chargers += 1;
    else oldHub.parking += 1;
  }
  entity.destinationSlotHeld = false;
  entity.heldSlotKind = null;
}

function computeSandboxHubMetrics() {
  const incomingDispatchByHub = new Map();
  for (const dispatch of sandboxRuntime.activeDispatches) {
    if (dispatch.status !== "in_transit") continue;
    const remaining = dispatch.vehicles.filter((v) => v.status === "in_transit").length;
    if (remaining > 0) {
      incomingDispatchByHub.set(
        dispatch.destinationHubId,
        (incomingDispatchByHub.get(dispatch.destinationHubId) || 0) + remaining,
      );
    }
  }

  const incomingRentalByHub = new Map();
  const incomingPersonalByHub = new Map();
  const heldIncomingByHub = new Map();
  const unheldIncomingByHub = new Map();

  for (const entity of sandboxRuntime.entities) {
    if (!entity.targetHubId) continue;
    const activeOnRoad = ["moving", "low_battery", "broken"].includes(entity.status);
    if (!activeOnRoad) continue;

    if (entity.kind === "rental" && entity.phase === "riding_to_dest") {
      incomingRentalByHub.set(
        entity.targetHubId,
        (incomingRentalByHub.get(entity.targetHubId) || 0) + 1,
      );
      if (entity.destinationSlotHeld && entity.heldSlotKind !== "charger") {
        heldIncomingByHub.set(
          entity.targetHubId,
          (heldIncomingByHub.get(entity.targetHubId) || 0) + 1,
        );
      } else {
        unheldIncomingByHub.set(
          entity.targetHubId,
          (unheldIncomingByHub.get(entity.targetHubId) || 0) + 1,
        );
      }
    } else if (entity.kind === "parking" && entity.status !== "low_battery") {
      incomingPersonalByHub.set(
        entity.targetHubId,
        (incomingPersonalByHub.get(entity.targetHubId) || 0) + 1,
      );
      if (entity.destinationSlotHeld && entity.heldSlotKind !== "charger") {
        heldIncomingByHub.set(
          entity.targetHubId,
          (heldIncomingByHub.get(entity.targetHubId) || 0) + 1,
        );
      } else {
        unheldIncomingByHub.set(
          entity.targetHubId,
          (unheldIncomingByHub.get(entity.targetHubId) || 0) + 1,
        );
      }
    } else if (entity.kind === "charging" && entity.status === "broken" && entity.destinationSlotHeld && entity.heldSlotKind !== "charger") {
      incomingPersonalByHub.set(
        entity.targetHubId,
        (incomingPersonalByHub.get(entity.targetHubId) || 0) + 1,
      );
      heldIncomingByHub.set(
        entity.targetHubId,
        (heldIncomingByHub.get(entity.targetHubId) || 0) + 1,
      );
    }
  }

  const byHubId = new Map();
  const list = sandboxRuntime.hubs.map((h) => {
    const stationedShared = Math.max(0, Number(h.totalBikes ?? h.bikes ?? 0));
    const stationedExtra = Math.max(0, Number(h.occupiedExtraSlots ?? 0));
    const incomingDispatch = incomingDispatchByHub.get(h.id) || 0;
    const incomingRental = incomingRentalByHub.get(h.id) || 0;
    const incomingPersonal = incomingPersonalByHub.get(h.id) || 0;
    const incoming = incomingDispatch + incomingRental + incomingPersonal;

    const heldIncoming = incomingDispatch + (heldIncomingByHub.get(h.id) || 0);
    const unheldIncoming = unheldIncomingByHub.get(h.id) || 0;

    const rawParking = Math.max(0, Number(h.parking ?? 0));
    const effectiveParking = Math.max(0, rawParking - unheldIncoming);
    const chargers = Math.max(0, Number(h.chargers ?? 0));

    const occupiedSlots = stationedShared + stationedExtra + incoming;
    const totalSharedBikes = stationedShared + incomingDispatch + incomingRental;
    const totalSlots = Math.max(1, stationedShared + stationedExtra + heldIncoming + rawParking);
    const cap = Math.min(100, Math.round((occupiedSlots / totalSlots) * 100));

    const view = {
      ...h,
      bikes: Math.max(0, Number(h.bikes ?? 0)),
      dispatchBikes: Math.max(0, Number(h.bikes ?? 0)),
      totalBikes: occupiedSlots,
      occupiedSlots,
      totalSharedBikes,
      parking: effectiveParking,
      chargers,
      incoming,
      incomingDispatch,
      incomingRental,
      incomingPersonal,
      unheldIncomingPersonal: 0,
      totalSlots,
      currentVehicles: occupiedSlots,
      freeParking: effectiveParking,
      availableVehicles: Math.max(0, Number(h.bikes ?? 0)),
      cap,
    };
    byHubId.set(h.id, view);
    return view;
  });

  return { list, byHubId };
}

export function recalculateSandboxRecommendation() {
  const hubs = sandboxRuntime.hubs;
  if (hubs.length < 2) return;

  const { list: metrics } = computeSandboxHubMetrics();
  const ranked = metrics.slice().sort((a, b) => b.cap - a.cap);

  const overloadedHubs = ranked.filter((h) => h.cap > 80);
  const underloadedHubs = ranked.filter((h) => h.cap < 20);
  const hasImbalance = overloadedHubs.length > 0 || underloadedHubs.length > 0;

  const plan = findBestDispatchPlan(metrics, { allowPreventive: true });
  const source = plan?.source || overloadedHubs[0] || ranked[0];
  const dest = plan?.dest || underloadedHubs[underloadedHubs.length - 1] || ranked[ranked.length - 1];
  const safeQuantity = plan?.quantity || 0;
  const predSourceCap = plan ? plan.afterSourcePct : source.cap;
  const predDestCap = plan ? plan.afterDestPct : dest.cap;

  const brokenRoadCount = sandboxRuntime.entities.filter((e) => e.status === "broken_midroute" || e.status === "out_of_battery").length;
  const brokenHubCount = sandboxRuntime.entities.filter((e) => e.status === "broken").length;
  const lowBatCount = sandboxRuntime.entities.filter((e) => e.status === "low_battery" || e.status === "charging" || e.status === "queued_charging").length;

  let reason = "";
  if (hasImbalance && safeQuantity > 0) {
    const targetRangeText = (predSourceCap >= 20 && predSourceCap <= 80 && predDestCap >= 20 && predDestCap <= 80)
      ? "đưa cả 2 Hub về thẳng vùng cân bằng Xanh ngay trong 1 lần điều phối"
      : `đưa ${source.name} về ~${predSourceCap}% và ${dest.name} về ~${predDestCap}%`;

    if (source.cap > 80 && dest.cap < 20) {
      reason = `Mất cân bằng tải: ${source.name} quá tải (${source.cap}% > 80%) và ${dest.name} thiếu xe (${dest.cap}% < 20%). Điều chuyển ${safeQuantity} xe sẽ đưa ${source.name} về ~${predSourceCap}% và ${dest.name} về ~${predDestCap}% (${targetRangeText}, đã tính cả xe đang trên đường đến).`;
    } else if (source.cap > 80) {
      reason = `Giảm tải dứt điểm: ${source.name} đạt tỷ lệ lấp đầy ${source.cap}% (> 80%). Điều chuyển ${safeQuantity} xe sang ${dest.name} (${dest.cap}%) sẽ đưa ${source.name} về mức Xanh ~${predSourceCap}% và giữ ${dest.name} an toàn ở ~${predDestCap}% (đã tính xe đang chạy tới).`;
    } else if (dest.cap < 20) {
      reason = `Bổ sung thiếu hụt: ${dest.name} đang thiếu phương tiện (${dest.cap}% < 20%). Chi viện ${safeQuantity} xe từ ${source.name} (${source.cap}%) sẽ nâng ${dest.name} lên mức Xanh ~${predDestCap}% mà vẫn giữ ${source.name} ổn định ở ~${predSourceCap}%.`;
    } else {
      reason = `Điều phối cân bằng: Điều chuyển ${safeQuantity} xe từ ${source.name} (${source.cap}%) sang ${dest.name} (${dest.cap}%) (${targetRangeText}).`;
    }
  } else if (!hasImbalance && safeQuantity > 0) {
    reason = `Cân bằng tải dự phòng: ${source.name} (${source.cap}%) và ${dest.name} (${dest.cap}%) có chênh lệch tải (${source.cap - dest.cap}%). Điều chuyển ${safeQuantity} xe trong Sandbox sẽ đưa ${source.name} về ~${predSourceCap}% và ${dest.name} về ~${predDestCap}% (đã tính xe đang trên đường đến).`;
  } else if (hasImbalance && safeQuantity === 0) {
    const starved = underloadedHubs[0];
    const overloaded = overloadedHubs[0];
    if (starved && !overloaded) {
      reason = `Cảnh báo: ${starved.name} đang thiếu phương tiện (${starved.cap}% < 20%), tuy nhiên các Hub còn lại không có đủ xe dư để chi viện mà vẫn giữ trên ngưỡng Xanh (> 20%).`;
    } else if (overloaded && !starved) {
      reason = `Cảnh báo: ${overloaded.name} đang quá tải (${overloaded.cap}% > 80%), tuy nhiên các Hub lân cận (sau khi cộng cả lượng xe đang trên đường chạy tới) hiện không còn đủ ô trống an toàn (≤ 80%) để tiếp nhận.`;
    } else {
      reason = `Cảnh báo mất cân bằng mạng lưới, nhưng số lượng ô đỗ trống và lượng xe khả dụng hiện chưa đủ điều kiện điều chuyển an toàn.`;
    }
  } else {
    reason = `Mạng lưới ổn định: Tất cả các Hub (kể cả lượng xe đang trên đường chạy đến) đều đang vận hành trong vùng Xanh an toàn (20%–80%).`;
  }

  if (brokenRoadCount > 0) {
    reason += ` Có ${brokenRoadCount} phương tiện gặp sự cố dừng trên đường chờ xe cứu hộ thu hồi.`;
  }
  if (brokenHubCount > 0) {
    reason += ` Có ${brokenHubCount} xe hỏng đang trên lộ trình về ô khẩn cấp tại Hub.`;
  }
  if (lowBatCount > 0) {
    reason += ` Có ${lowBatCount} phương tiện pin yếu đang tự động định tuyến về trụ sạc.`;
  }

  sandboxRuntime.recommendation = {
    sourceHubId: source.id,
    sourceName: source.name,
    sourceCapacity: source.cap,
    destinationHubId: dest.id,
    destinationName: dest.name,
    destinationCapacity: dest.cap,
    quantity: safeQuantity,
    predictedSourceCapacity: predSourceCap,
    predictedDestinationCapacity: predDestCap,
    hasImbalance,
    reason,
  };

  if (hasImbalance && safeQuantity > 0) {
    const alertKey = `${source.id}:${source.cap}->${dest.id}:${dest.cap}:${safeQuantity}`;
    const now = Date.now();
    if (sandboxRuntime.lastImbalanceAlertKey !== alertKey && (now - (sandboxRuntime.lastImbalanceAlertTime || 0)) > 6000) {
      sandboxRuntime.lastImbalanceAlertKey = alertKey;
      sandboxRuntime.lastImbalanceAlertTime = now;
      let toastMsg = "";
      if (source.cap > 80 && dest.cap < 20) {
        toastMsg = `⚠️ Cảnh báo mất cân bằng! ${source.name} (${source.cap}%) quá tải, ${dest.name} (${dest.cap}%) thiếu xe. Đề xuất điều chuyển ${safeQuantity} xe.`;
      } else if (source.cap > 80) {
        toastMsg = `⚠️ Cảnh báo quá tải tại ${source.name} (${source.cap}%)! Đề xuất điều chuyển ${safeQuantity} xe sang ${dest.name}.`;
      } else {
        toastMsg = `⚠️ Cảnh báo thiếu xe tại ${dest.name} (${dest.cap}%)! Đề xuất chi viện ${safeQuantity} xe từ ${source.name} (${source.cap}%).`;
      }
      showToast(toastMsg, "warning");
    }
  }
}

function stepSandboxDispatches() {
  const deltaMs = SANDBOX_TICK_MS * sandboxRuntime.speedMultiplier;
  for (const dispatch of sandboxRuntime.activeDispatches) {
    if (dispatch.status !== "in_transit") continue;
    const dest = sandboxRuntime.hubs.find((h) => h.id === dispatch.destinationHubId);

    for (const vehicle of dispatch.vehicles) {
      if (vehicle.status !== "in_transit") continue;
      vehicle.elapsedMs += deltaMs;

      // Chưa đến nhịp rời trạm (staggered convoy)
      if (vehicle.elapsedMs <= 0) {
        vehicle.progress = 0;
        continue;
      }

      const progress = Math.min(1, Math.max(0, vehicle.elapsedMs / vehicle.durationMs));
      vehicle.progress = progress;

      // Nội suy chính xác men theo từng đoạn đường OpenStreetMap (theo virtual-vehicle.js)
      const pos = interpolateAlongPolyline(dispatch.segments, dispatch.totalDistanceKm, progress);
      if (pos) {
        vehicle.latitude = Number(pos.latitude.toFixed(6));
        vehicle.longitude = Number(pos.longitude.toFixed(6));
      }

      // Tiêu hao pin tỉ lệ thuận theo tiến trình quãng đường di chuyển
      const currentDrain = Math.round(vehicle.totalTripDrain * progress);
      vehicle.battery = Math.max(5, vehicle.startBattery - currentDrain);

      // Khi phương tiện điều chuyển đã đến Hub đích
      if (progress >= 1) {
        vehicle.latitude = dispatch.destination.latitude;
        vehicle.longitude = dispatch.destination.longitude;
        vehicle.battery = Math.max(5, vehicle.startBattery - vehicle.totalTripDrain);
        vehicle.status = vehicle.battery < 20 ? "low_battery" : "arrived";
        dispatch.arrivedCount += 1;

        if (dest) {
          dest.totalBikes += 1;
          if (vehicle.battery >= 20) {
            dest.bikes += 1;
          }
          dest.totalBikes = Math.max(dest.bikes, dest.totalBikes);
          if (vehicle.battery >= 20) {
            promoteWaitingBikeQueue(dest);
          }
        }

        if (dispatch.arrivedCount >= dispatch.vehicles.length) {
          dispatch.status = "completed";
          dispatch.completedAt = Date.now();
          const avgBattery = Math.round(
            dispatch.vehicles.reduce((sum, v) => sum + v.battery, 0) / Math.max(1, dispatch.vehicles.length),
          );
          const lowBatArrived = dispatch.vehicles.filter((v) => v.battery < 20).length;
          const destCap = dest ? (computeSandboxHubMetrics().byHubId.get(dest.id)?.cap ?? hubCapacity(dest)) : 0;
          addSandboxLog(
            `✅ Điều phối ảo ${dispatch.code} hoàn tất: ${dispatch.arrivedCount}/${dispatch.quantity} xe đã đến ${dispatch.destinationName} (tải hiện tại ${destCap}%, pin TB còn ${avgBattery}%${lowBatArrived ? `, ${lowBatArrived} xe pin yếu cần sạc` : ""}).`,
            lowBatArrived ? "warning" : "info",
          );
          showToast(`✅ Điều phối ảo ${dispatch.code} đã cập bến ${dispatch.destinationName} (${dispatch.arrivedCount} xe)!`);
        }
      }
    }
  }
}

function stepSandboxEntities() {
  const hasActiveDispatches = sandboxRuntime.activeDispatches.some((d) => d.status === "in_transit");
  if (!sandboxRuntime.running || (!sandboxRuntime.entities.length && !hasActiveDispatches)) return;
  sandboxRuntime.tickCount += 1;
  if (hasActiveDispatches) {
    stepSandboxDispatches();
  }
  const stepMeters = 20 * sandboxRuntime.speedMultiplier;

  for (const entity of sandboxRuntime.entities) {
    // 1. Nếu xe đang sạc tại trụ của Hub: tăng % pin theo công suất trụ sạc x hiệu suất / dung lượng pin
    if (entity.status === "charging") {
      const chargeStep = Math.max(1, Math.round((0.8 * 0.85 / (entity.batteryCapacityKwh || 0.75)) * 2 * sandboxRuntime.speedMultiplier));
      entity.battery = Math.min(100, entity.battery + chargeStep);
      if (entity.battery >= 100) {
        const wasRentedBike = entity.kind === "rental" && entity.phase === "riding_to_dest";
        entity.status = "arrived";
        entity.phase = "completed";
        const hub = sandboxRuntime.hubs.find((h) => h.id === entity.targetHubId);
        if (hub) {
          hub.chargers += 1;
          if (wasRentedBike) {
            if (hub.parking > 0) hub.parking -= 1;
            hub.totalBikes += 1;
            hub.bikes += 1;
            promoteWaitingBikeQueue(hub);
          }
          addSandboxLog(`${entity.accountName} (${entity.vehicleCode}) đã sạc đầy 100%, trụ sạc tại ${hub.name} tự ngắt và sẵn sàng tiếp nhận xe tiếp theo.`, "info");
          // Đôn xe tiếp theo từ hàng đợi sạc ưu tiên nếu có
          promoteSandboxChargingQueue(hub);
        }
      }
      continue;
    }

    // 2. Các trạng thái dừng hoặc chờ
    if (["out_of_battery", "broken_midroute", "rejected_trust", "arrived", "waiting_bike", "queued_charging"].includes(entity.status)) continue;

    entity.elapsedTicks += 1;

    // 3. Tiêu hao pin theo dung lượng batteryCapacityKwh khi xe đang di chuyển trên đường
    if (entity.kind !== "pedestrian" && entity.vehicleCode !== "ĐI BỘ" && entity.status !== "broken" && entity.status !== "broken_midroute"
      && sandboxRuntime.tickCount % Math.max(3, Math.round((entity.batteryCapacityKwh || 0.75) * 9)) === 0) {
      entity.battery = Math.max(0, entity.battery - 1);
      if (entity.battery === 0) {
        entity.status = "out_of_battery";
        releaseEntityHeldSlot(entity);
        addSandboxLog(`${entity.accountName} (${entity.vehicleCode}) cạn pin 0% trên đường, dừng xe an toàn chờ đội vận hành thu hồi về Hub gần nhất (không trừ điểm uy tín).`, "danger");
        continue;
      } else if (entity.battery < 20 && entity.status === "moving") {
        entity.status = "low_battery";
        redirectEntityToNearestHub(entity, "low_battery");
      }
    }

    // 4. Di chuyển bám sát từng đoạn đường trên đồ thị OSM
    const progress = entity.path?.length > 1 ? entity.pathIndex / (entity.path.length - 1) : 0;
    if (progress >= 0.75 && !entity.assignedBay && entity.targetHubId) {
      const idNum = Number(String(entity.id).replace(/\D/g, "").slice(-2) || 1);
      entity.assignedBay = `Ô P-0${(idNum % 8) + 1}`;
    }

    let remainingMeters = entity.status === "broken"
      ? stepMeters * 0.45
      : entity.phase === "walking_to_source"
        ? stepMeters * 0.5
        : stepMeters;

    while (remainingMeters > 0 && entity.path && entity.pathIndex < entity.path.length - 1) {
      const nextWaypoint = entity.path[entity.pathIndex + 1];
      const currentPos = { lat: entity.lat, lng: entity.lng };
      const segDist = haversineMeters(currentPos, nextWaypoint);

      if (segDist <= remainingMeters) {
        entity.lat = nextWaypoint.lat;
        entity.lng = nextWaypoint.lng;
        if (Number.isInteger(nextWaypoint.nodeIndex)) {
          entity.currentNodeIndex = nextWaypoint.nodeIndex;
        }
        entity.pathIndex += 1;
        remainingMeters -= segDist;

        if (entity.pathIndex >= entity.path.length - 1) {
          handleEntityArrivalAtHub(entity);
          break;
        }
      } else {
        const ratio = remainingMeters / segDist;
        entity.lat = Number((entity.lat + (nextWaypoint.lat - entity.lat) * ratio).toFixed(6));
        entity.lng = Number((entity.lng + (nextWaypoint.lng - entity.lng) * ratio).toFixed(6));
        remainingMeters = 0;
      }
    }
  }

  recalculateSandboxRecommendation();
  syncSandboxLayersAndDOM();
}

function redirectEntityToNearestHub(entity, mode, explicitHub = null) {
  const newHub = explicitHub || chooseTargetHub({ lat: entity.lat, lng: entity.lng }, "auto", mode);
  if (!newHub) return;

  if (entity.destinationSlotHeld && entity.targetHubId !== newHub.id) {
    releaseEntityHeldSlot(entity);
  }

  if (!entity.destinationSlotHeld) {
    if (mode === "broken") {
      if (newHub.parking > 0) {
        newHub.parking -= 1;
        entity.destinationSlotHeld = true;
        entity.heldSlotKind = "parking";
      } else if (newHub.chargers > 0) {
        newHub.chargers -= 1;
        entity.destinationSlotHeld = true;
        entity.heldSlotKind = "charger";
      }
    } else if (newHub.parking > 0) {
      newHub.parking -= 1;
      entity.destinationSlotHeld = true;
      entity.heldSlotKind = "parking";
    }
  }

  entity.targetHubId = newHub.id;
  entity.targetHubName = newHub.name;
  const nearestNode = findNearestValidRoadNode({ lat: entity.lat, lng: entity.lng });
  entity.currentNodeIndex = nearestNode;
  const routeObj = buildRoadRouteForEntity({ lat: entity.lat, lng: entity.lng, nodeIndex: nearestNode }, newHub);
  entity.path = routeObj.points;
  entity.pathIndex = 0;
  entity.routeDistanceKm = routeObj.distanceKm;
  entity.expectedDurationMinutes = estimateDynamicTimeoutMinutes(routeObj.distanceKm);

  if (mode === "low_battery") {
    addSandboxLog(`${entity.accountName} (${entity.vehicleCode}) pin còn ${entity.battery}% (<20%), tự động giữ lịch sạc ưu tiên và dẫn đường về ${newHub.name}.`, "warning");
  } else if (mode === "broken") {
    addSandboxLog(`${entity.accountName} báo hỏng xe ${entity.vehicleCode}: Đã khóa khẩn cấp 1 ô tại ${newHub.name} và mở lộ trình về trạm chờ kỹ thuật viên.`, "danger");
  }
}

function handleEntityArrivalAtHub(entity) {
  const hub = sandboxRuntime.hubs.find((h) => h.id === entity.targetHubId);
  if (!hub) {
    entity.status = "arrived";
    return;
  }

  // Trường hợp 1: Xe gặp sự cố hỏng về trạm đã tới nơi
  if (entity.status === "broken") {
    if (entity.heldSlotKind !== "charger") {
      if (!entity.destinationSlotHeld && hub.parking > 0) {
        hub.parking -= 1;
      }
      hub.occupiedExtraSlots = (hub.occupiedExtraSlots || 0) + 1;
    }
    entity.status = "arrived";
    entity.phase = "completed";
    entity.destinationSlotHeld = false;
    entity.heldSlotKind = null;
    addSandboxLog(`${entity.accountName} đã đưa xe hỏng ${entity.vehicleCode} vào ô khẩn cấp tại ${hub.name}, chờ kỹ thuật viên xử lý.`, "warning");
    return;
  }

  // Trường hợp 2: Sinh viên thuê xe (rental) đang đi bộ tới Hub nguồn để nhận xe
  if (entity.kind === "rental" && entity.phase === "walking_to_source") {
    if (hub.bikes > 0) {
      // Lấy 1 xe dùng chung từ Hub nguồn: -1 xe, +1 ô đỗ trống tại Hub nguồn (bảo toàn)
      hub.bikes = Math.max(0, hub.bikes - 1);
      hub.totalBikes = Math.max(0, hub.totalBikes - 1);
      hub.parking += 1;

      entity.phase = "riding_to_dest";
      entity.vehicleCode = `EB-S${String(randomIntBetween(10, 99))}`;
      entity.serviceName = "Đang thuê xe điện chung";
      entity.battery = randomIntBetween(60, 95);
      entity.speedKmh = randomIntBetween(18, 22);
      entity.targetHubId = entity.finalTargetHubId;
      entity.targetHubName = entity.finalTargetHubName;

      // Giữ trước 1 ô đỗ tại Hub đích nếu còn chỗ
      const destHub = sandboxRuntime.hubs.find((h) => h.id === entity.finalTargetHubId) || hub;
      if (destHub && destHub.parking > 0) {
        destHub.parking -= 1;
        entity.destinationSlotHeld = true;
        entity.heldSlotKind = "parking";
      }

      // Lộ trình từ Hub nguồn tới Hub đích qua Dijkstra OSM
      const routeObj = buildRoadRouteForEntity(
        { lat: hub.latitude, lng: hub.longitude, nodeIndex: sandboxRuntime.hubNodeMap.get(hub.id) },
        destHub,
      );
      entity.path = routeObj.points;
      entity.pathIndex = 0;
      entity.routeDistanceKm = routeObj.distanceKm;
      entity.expectedDurationMinutes = estimateDynamicTimeoutMinutes(routeObj.distanceKm);

      addSandboxLog(
        `${entity.accountName} đã nhận xe ${entity.vehicleCode} (pin ${entity.battery}%) tại ${hub.name} (giải phóng 1 ô đỗ nguồn), tiếp tục di chuyển về ${entity.targetHubName}.`,
        "info",
      );
      return;
    }

    // Hub nguồn tạm hết xe pin > 50%: Xếp hàng chờ xe tại Hub nguồn
    entity.phase = "waiting_bike";
    entity.status = "waiting_bike";
    entity.serviceName = "Xếp hàng chờ xe tại Hub";
    addSandboxLog(
      `${entity.accountName} đến ${hub.name} nhưng Hub tạm hết xe pin > 50%, xếp vào hàng đợi chờ nhận xe.`,
      "warning",
    );
    return;
  }

  // Trường hợp 3: Sinh viên hoặc xe có nhu cầu sạc (charging hoặc low_battery)
  if (entity.kind === "charging" || entity.battery < 20 || entity.status === "low_battery") {
    releaseEntityHeldSlot(entity);
    if (hub.chargers > 0) {
      hub.chargers = Math.max(0, hub.chargers - 1);
      entity.status = "charging";
      entity.serviceName = "Đang sạc tại trụ thông minh";
      entity.trustScore = Math.min(100, entity.trustScore + 2);
      addSandboxLog(`${entity.accountName} (${entity.vehicleCode}, pin ${entity.battery}%) bắt đầu cắm sạc tại ${hub.name}.`, "info");
      return;
    }

    // Hết trụ sạc: Xếp vào hàng đợi ưu tiên sạc thông minh
    entity.status = "queued_charging";
    entity.queueRequestedAt = Date.now();
    entity.serviceName = "Xếp hàng đợi sạc ưu tiên";
    addSandboxLog(`${entity.accountName} (${entity.vehicleCode}, pin ${entity.battery}%) xếp vào hàng đợi sạc tại ${hub.name} do tất cả trụ sạc đang bận.`, "warning");
    return;
  }

  // Trường hợp 4: Sinh viên trả xe dùng chung tại Hub đích (rental)
  if (entity.kind === "rental" && entity.phase === "riding_to_dest") {
    if (entity.destinationSlotHeld && entity.heldSlotKind !== "charger") {
      entity.destinationSlotHeld = false;
      entity.heldSlotKind = null;
    } else {
      releaseEntityHeldSlot(entity);
      if (hub.parking > 0) {
        hub.parking = Math.max(0, hub.parking - 1);
      }
    }
    // Trả xe vào Hub đích: +1 xe vào Hub đích (bảo toàn phương tiện hệ thống)
    hub.totalBikes += 1;
    if (entity.battery > 50) {
      hub.bikes += 1;
    }
    hub.totalBikes = Math.max(hub.bikes, hub.totalBikes);
    entity.status = "arrived";
    entity.phase = "completed";
    entity.trustScore = Math.min(100, entity.trustScore + 2);
    addSandboxLog(
      `${entity.accountName} đã trả xe ${entity.vehicleCode} (pin ${entity.battery}%) vào ${entity.assignedBay || "ô đỗ"} tại ${hub.name} (+2đ uy tín → ${entity.trustScore}/100).`,
      "info",
    );

    // Kiểm tra và cấp xe cho sinh viên đang xếp hàng đợi xe tại Hub này nếu có
    promoteWaitingBikeQueue(hub);
    return;
  }

  // Trường hợp 5: Gửi xe cá nhân vào ô đỗ Hub đích (parking)
  if (entity.kind === "parking") {
    if (entity.destinationSlotHeld && entity.heldSlotKind !== "charger") {
      entity.destinationSlotHeld = false;
      entity.heldSlotKind = null;
      hub.occupiedExtraSlots = (hub.occupiedExtraSlots || 0) + 1;
      entity.status = "arrived";
      entity.phase = "completed";
      entity.trustScore = Math.min(100, entity.trustScore + 2);
      addSandboxLog(`${entity.accountName} đã gửi xe cá nhân ${entity.vehicleCode} vào ô đỗ tại ${hub.name} (+2đ uy tín).`, "info");
      return;
    }
    if (hub.parking > 0) {
      hub.parking = Math.max(0, hub.parking - 1);
      hub.occupiedExtraSlots = (hub.occupiedExtraSlots || 0) + 1;
      entity.status = "arrived";
      entity.phase = "completed";
      entity.trustScore = Math.min(100, entity.trustScore + 2);
      addSandboxLog(`${entity.accountName} đã gửi xe cá nhân ${entity.vehicleCode} vào ô đỗ tại ${hub.name} (+2đ uy tín).`, "info");
      return;
    }

    // Hub hết chỗ đỗ: Tự động chuyển hướng sang Hub dự phòng có quãng đường đường bộ ngắn nhất
    const altHub = sandboxRuntime.hubs
      .filter((h) => h.id !== hub.id && h.parking > 0)
      .sort((a, b) => sandboxRoadDistanceMeters({ lat: entity.lat, lng: entity.lng }, a)
        - sandboxRoadDistanceMeters({ lat: entity.lat, lng: entity.lng }, b))[0];
    if (altHub) {
      redirectEntityToNearestHub(entity, "moving", altHub);
      addSandboxLog(`${hub.name} đã kín chỗ! Tự động chuyển hướng xe cá nhân của ${entity.accountName} sang ${altHub.name}.`, "warning");
    } else {
      entity.status = "arrived";
      addSandboxLog(`Tất cả các Hub đều kín chỗ đỗ khi ${entity.accountName} đến ${hub.name}!`, "danger");
    }
    return;
  }

  entity.status = "arrived";
}

export function ensureSimulationLoop() {
  if (simulationInterval) window.clearInterval(simulationInterval);
  simulationInterval = window.setInterval(() => {
    const mapEl = document.getElementById("sandbox-leaflet-map");
    if (!mapEl || !mapEl.isConnected) return;
    stepSandboxEntities();
  }, SANDBOX_TICK_MS);
}

export function stopSimulationLoop() {
  if (simulationInterval) {
    window.clearInterval(simulationInterval);
    simulationInterval = undefined;
  }
}

export function updateSandboxEntity(entityId, changes) {
  const entity = sandboxRuntime.entities.find((e) => e.id === entityId);
  if (!entity) return null;

  if (changes.trustScore !== undefined) {
    entity.trustScore = Math.max(0, Math.min(100, Number(changes.trustScore)));
    if (entity.trustScore <= 20 && entity.status === "moving") {
      entity.status = "rejected_trust";
      addSandboxLog(`${entity.accountName} bị tạm ngưng dịch vụ do điểm uy tín còn ${entity.trustScore}/100 (<= 20đ).`, "danger");
    } else if (entity.trustScore > 20 && entity.status === "rejected_trust") {
      entity.status = "moving";
      addSandboxLog(`${entity.accountName} đã đóng góp quỹ bảo trì khôi phục điểm uy tín (${entity.trustScore}/100) và tiếp tục hành trình.`, "info");
    }
  }

  if (changes.battery !== undefined) {
    entity.battery = Math.max(0, Math.min(100, Number(changes.battery)));
    if (entity.battery === 0) {
      entity.status = "out_of_battery";
    } else if (entity.battery < 20 && entity.status === "moving") {
      entity.status = "low_battery";
      redirectEntityToNearestHub(entity, "low_battery");
    } else if (entity.battery >= 20 && entity.status === "low_battery") {
      entity.status = "moving";
    }
  }

  if (changes.status !== undefined) {
    if (changes.status === "expired_penalty" || changes.status === "expired_timeout") {
      // NIFR-04: Quá hạn giữ chỗ -> thu hồi ô đỗ đã giữ trước, trừ 20 điểm uy tín
      releaseEntityHeldSlot(entity);
      entity.trustScore = Math.max(0, entity.trustScore - 20);
      if (entity.trustScore <= 20) {
        entity.status = "rejected_trust";
        addSandboxLog(`${entity.accountName} quá hạn giữ chỗ: Tự động hủy ô và trừ 20 điểm uy tín (${entity.trustScore}/100đ). Tài khoản bị tạm khóa dịch vụ do điểm uy tín <= 20đ.`, "danger");
      } else {
        entity.status = "arrived";
        addSandboxLog(`${entity.accountName} quá hạn giữ chỗ không check-in: Đã tự động thu hồi chỗ đặt và trừ 20 điểm uy tín (${entity.trustScore}/100đ).`, "warning");
      }
    } else {
      entity.status = changes.status;
      if (entity.status === "broken_midroute") {
        releaseEntityHeldSlot(entity);
        addSandboxLog(`Đã gán sự cố Hỏng giữa đường cho ${entity.accountName} (${entity.vehicleCode}), phương tiện dừng an toàn trên đường chờ xe cứu hộ thu hồi (không trừ điểm uy tín).`, "danger");
      } else if (entity.status === "out_of_battery") {
        entity.battery = 0;
        releaseEntityHeldSlot(entity);
        addSandboxLog(`Đã gán sự cố Hết pin (0%) trên đường cho ${entity.accountName} (${entity.vehicleCode}), dừng xe chờ thu hồi (không trừ điểm uy tín).`, "danger");
      } else if (entity.status === "broken") {
        redirectEntityToNearestHub(entity, "broken");
      } else if (entity.status === "low_battery") {
        if (entity.battery >= 20) entity.battery = 15;
        redirectEntityToNearestHub(entity, "low_battery");
      } else if (entity.status === "moving") {
        if (entity.battery === 0) entity.battery = 75;
        const destHub = sandboxRuntime.hubs.find((h) => h.id === entity.targetHubId) || sandboxRuntime.hubs[0];
        if (destHub) {
          const nearestNode = findNearestValidRoadNode({ lat: entity.lat, lng: entity.lng });
          const routeObj = buildRoadRouteForEntity({ lat: entity.lat, lng: entity.lng, nodeIndex: nearestNode }, destHub);
          entity.path = routeObj.points;
          entity.pathIndex = 0;
        }
        addSandboxLog(`Đã khôi phục hành trình trên đường cho ${entity.accountName} (${entity.vehicleCode}).`, "info");
      }
    }
  }

  if (changes.targetHubId !== undefined) {
    const destHub = sandboxRuntime.hubs.find((h) => h.id === changes.targetHubId);
    if (destHub) {
      if (entity.destinationSlotHeld && entity.targetHubId !== destHub.id) {
        releaseEntityHeldSlot(entity);
      }
      if (!entity.destinationSlotHeld && destHub.parking > 0) {
        destHub.parking -= 1;
        entity.destinationSlotHeld = true;
        entity.heldSlotKind = "parking";
      }
      entity.targetHubId = destHub.id;
      entity.targetHubName = destHub.name;
      const nearestNode = findNearestValidRoadNode({ lat: entity.lat, lng: entity.lng });
      const routeObj = buildRoadRouteForEntity({ lat: entity.lat, lng: entity.lng, nodeIndex: nearestNode }, destHub);
      entity.path = routeObj.points;
      entity.pathIndex = 0;
      entity.routeDistanceKm = routeObj.distanceKm;
      entity.expectedDurationMinutes = estimateDynamicTimeoutMinutes(routeObj.distanceKm);
      if (entity.status === "arrived") entity.status = "moving";
    }
  }

  recalculateSandboxRecommendation();
  syncSandboxLayersAndDOM();
  return entity;
}

export function triggerBatchChaos(chaosType) {
  const active = sandboxRuntime.entities.filter((e) => e.status !== "arrived");
  const pool = active.length ? active : sandboxRuntime.entities;
  if (chaosType === "batch-low-battery") {
    let count = 0;
    for (const entity of pool.slice(0, Math.max(1, Math.ceil(pool.length * 0.5)))) {
      entity.battery = randomIntBetween(8, 18);
      entity.status = "low_battery";
      redirectEntityToNearestHub(entity, "low_battery");
      count += 1;
    }
    addSandboxLog(`Can thiệp hàng loạt: ${count} phương tiện báo pin yếu (<20%), tự động tìm đường bộ về Hub sạc gần nhất.`, "warning");
  } else if (chaosType === "batch-breakdown-midroute" || chaosType === "batch-breakdown") {
    let count = 0;
    for (const entity of pool.filter((e) => e.status === "moving" || e.status === "low_battery").slice(0, 3)) {
      updateSandboxEntity(entity.id, { status: "broken_midroute" });
      count += 1;
    }
    if (!count && pool[0]) updateSandboxEntity(pool[0].id, { status: "broken_midroute" });
    addSandboxLog(`Can thiệp hàng loạt: ${count || 1} xe gặp sự cố hỏng giữa đường, dừng xe an toàn chờ cứu hộ (không trừ điểm uy tín).`, "danger");
  } else if (chaosType === "batch-breakdown-hub") {
    let count = 0;
    for (const entity of pool.filter((e) => e.status === "moving" || e.status === "low_battery").slice(0, 2)) {
      updateSandboxEntity(entity.id, { status: "broken" });
      count += 1;
    }
    if (!count && pool[0]) updateSandboxEntity(pool[0].id, { status: "broken" });
    addSandboxLog(`Can thiệp hàng loạt: ${count || 1} xe báo hỏng về trạm, đã khóa khẩn cấp ô đỗ tại Hub tiếp nhận.`, "warning");
  } else if (chaosType === "batch-out-of-battery") {
    for (const entity of pool.filter((e) => e.status !== "out_of_battery").slice(0, 3)) {
      updateSandboxEntity(entity.id, { status: "out_of_battery" });
    }
    addSandboxLog("Can thiệp hàng loạt: 3 phương tiện cạn pin về 0%, dừng xe an toàn trên đường chờ thu hồi (không trừ điểm uy tín).", "danger");
  } else if (chaosType === "batch-charger-fault") {
    for (const hub of sandboxRuntime.hubs) {
      hub.chargers = Math.max(0, hub.chargers - 1);
    }
    addSandboxLog("Can thiệp hạ tầng: Giả lập giảm 1 trụ sạc khả dụng tại tất cả các Hub.", "danger");
  } else if (chaosType === "batch-restore-all") {
    for (const entity of sandboxRuntime.entities) {
      entity.battery = randomIntBetween(65, 95);
      entity.trustScore = Math.max(80, entity.trustScore);
      entity.status = "moving";
      const destHub = sandboxRuntime.hubs.find((h) => h.id === entity.targetHubId) || sandboxRuntime.hubs[0];
      if (destHub) {
        const nearestNode = findNearestValidRoadNode({ lat: entity.lat, lng: entity.lng });
        const routeObj = buildRoadRouteForEntity({ lat: entity.lat, lng: entity.lng, nodeIndex: nearestNode }, destHub);
        entity.path = routeObj.points;
        entity.pathIndex = 0;
      }
    }
    addSandboxLog("Đã khôi phục toàn bộ tài khoản và phương tiện giả lập về trạng thái hoạt động bình thường trên đường.", "info");
  }
  recalculateSandboxRecommendation();
  syncSandboxLayersAndDOM();
}

export function adjustSandboxHub(hubId, field, delta) {
  const hub = sandboxRuntime.hubs.find((h) => h.id === hubId);
  if (!hub) return;
  if (field === "bikes") {
    hub.bikes = Math.max(0, hub.bikes + delta);
    hub.totalBikes = Math.max(hub.bikes, hub.totalBikes + delta);
  } else if (field === "parking") {
    hub.parking = Math.max(0, hub.parking + delta);
  } else if (field === "chargers") {
    hub.chargers = Math.max(0, hub.chargers + delta);
  }
  addSandboxLog(`Điều chỉnh thông số ${hub.name}: ${field} (${delta > 0 ? `+${delta}` : delta}).`, "info");
  recalculateSandboxRecommendation();
  syncSandboxLayersAndDOM();
}

export function executeSandboxDispatch({ sourceHubId, destinationHubId, quantity }) {
  const qty = Math.max(1, Number(quantity) || 1);
  const source = sandboxRuntime.hubs.find((h) => h.id === sourceHubId);
  const dest = sandboxRuntime.hubs.find((h) => h.id === destinationHubId);
  if (!source || !dest || source.id === dest.id) return false;
  if (source.bikes < qty) {
    showToast(`Không đủ xe sẵn sàng tại ${source.name} để điều chuyển ảo.`, "warning");
    return false;
  }
  if (dest.parking < qty) {
    showToast(`Không đủ ô đỗ trống tại ${dest.name} để tiếp nhận điều chuyển ảo.`, "warning");
    return false;
  }

  // Bước 1: Khóa xe xuất phát tại Hub nguồn và giữ trước ô đỗ tại Hub đích (chưa cộng xe vào đích cho đến khi chạy tới nơi)
  source.bikes = Math.max(0, source.bikes - qty);
  source.totalBikes = Math.max(source.bikes, source.totalBikes - qty);
  source.parking += qty;
  dest.parking = Math.max(0, dest.parking - qty);

  // Bước 2: Tìm tuyến đường bộ OpenStreetMap (Dijkstra) và chia đoạn giống virtual-vehicle.js
  const sourceNode = sandboxRuntime.hubNodeMap.get(source.id)
    ?? findNearestValidRoadNode({ lat: source.latitude, lng: source.longitude });
  const routeObj = buildRoadRouteForEntity(
    { lat: source.latitude, lng: source.longitude, nodeIndex: sourceNode },
    dest,
  );
  const waypoints = [
    { latitude: source.latitude, longitude: source.longitude },
    ...(routeObj.points || []).map((p) => ({ latitude: p.lat, longitude: p.lng })),
    { latitude: dest.latitude, longitude: dest.longitude },
  ];
  const { segments, totalDistanceKm } = buildDispatchPolylineSegments(waypoints);
  const durationMs = Math.round(Math.max(25_000, Math.min(60_000, 30_000 + totalDistanceKm * 12_000)));

  const dispatchCode = `DSP-S${String(sandboxRuntime.dispatchSeq++).padStart(2, "0")}`;
  const capacities = [0.55, 0.75, 0.75, 0.80, 0.90];
  const vehicles = [];
  for (let i = 0; i < qty; i += 1) {
    const vSeq = sandboxRuntime.dispatchVehicleSeq++;
    const batteryCapacityKwh = capacities[vSeq % capacities.length];
    const startBattery = randomIntBetween(72, 95);
    const capacityRatio = 0.75 / batteryCapacityKwh;
    const totalTripDrain = Math.max(
      3,
      Math.round(totalDistanceKm * capacityRatio * DISPATCH_DRAIN_PERCENT_PER_KM),
    );
    const departureDelayMs = i * DISPATCH_CONVOY_STAGGER_MS;
    vehicles.push({
      id: `EB-V${String(vSeq).padStart(2, "0")}`,
      dispatchCode,
      batteryCapacityKwh,
      startBattery,
      battery: startBattery,
      totalTripDrain,
      departureDelayMs,
      elapsedMs: -departureDelayMs,
      durationMs,
      progress: 0,
      latitude: source.latitude,
      longitude: source.longitude,
      status: "in_transit",
    });
  }

  const dispatchOrder = {
    id: `${dispatchCode}-${Date.now()}`,
    code: dispatchCode,
    sourceHubId: source.id,
    sourceName: source.name,
    destinationHubId: dest.id,
    destinationName: dest.name,
    quantity: qty,
    waypoints,
    segments,
    totalDistanceKm,
    destination: { latitude: dest.latitude, longitude: dest.longitude },
    durationMs,
    vehicles,
    arrivedCount: 0,
    status: "in_transit",
    startedAt: Date.now(),
  };
  sandboxRuntime.activeDispatches.unshift(dispatchOrder);
  if (sandboxRuntime.activeDispatches.length > 10) {
    sandboxRuntime.activeDispatches = sandboxRuntime.activeDispatches.filter(
      (d, idx) => d.status === "in_transit" || idx < 6,
    );
  }

  // Bước 3: Tự động kích hoạt vòng lặp mô phỏng nếu đang tạm dừng
  sandboxRuntime.running = true;
  ensureSimulationLoop();
  const playBtn = document.querySelector('[data-action="sim-toggle-play"]');
  if (playBtn) {
    playBtn.className = "button button-outline";
    playBtn.textContent = "⏸ Tạm dừng";
  }

  const estSeconds = Math.ceil((durationMs + (qty - 1) * DISPATCH_CONVOY_STAGGER_MS) / (1000 * sandboxRuntime.speedMultiplier));
  const avgDrain = Math.round(vehicles.reduce((sum, v) => sum + v.totalTripDrain, 0) / vehicles.length);
  addSandboxLog(
    `🚚 Điều phối ảo ${dispatchCode} xuất phát: ${qty} xe từ ${source.name} → ${dest.name} (${totalDistanceKm.toFixed(2)} km, dự kiến ~${estSeconds}s ở ${sandboxRuntime.speedMultiplier}x, tiêu hao ~${avgDrain}% pin/xe).`,
    "info",
  );
  showToast(`🚚 ${dispatchCode}: ${qty} xe bắt đầu chạy từ ${source.name} → ${dest.name} (~${estSeconds}s)!`);
  recalculateSandboxRecommendation();
  syncSandboxLayersAndDOM();
  return true;
}

function createDispatchVehicleMarkerIcon(leaflet, vehicle) {
  return leaflet.divIcon({
    className: "sim-dispatch-marker-wrapper",
    html: `
      <div style="position:relative;width:34px;height:34px;background:#ea580c;border:2px solid #ffffff;border-radius:50%;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 8px rgba(0,0,0,0.35);cursor:pointer;" title="${escapeHtml(vehicle.id)} (${vehicle.battery}%)">
        <span style="position:absolute;top:-4px;left:-4px;right:-4px;bottom:-4px;border:2px solid #f59e0b;border-radius:50%;animation:pulse-marker 1.5s infinite;pointer-events:none;"></span>
        <span style="font-size:15px;line-height:1;">🚴</span>
        <span style="position:absolute;bottom:-8px;background:#1c2434;color:#ffffff;font-size:9px;font-weight:700;padding:0 4px;border-radius:6px;line-height:1.3;">${vehicle.battery}%</span>
      </div>
    `,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    popupAnchor: [0, -18],
  });
}

function formatDispatchVehiclePopup(dispatch, vehicle) {
  const remainingMs = Math.max(0, vehicle.durationMs - Math.max(0, vehicle.elapsedMs));
  const etaSec = Math.ceil(remainingMs / (1000 * sandboxRuntime.speedMultiplier));
  const pct = Math.round(vehicle.progress * 100);
  const drained = Math.max(0, vehicle.startBattery - vehicle.battery);
  return `
    <div style="min-width:195px;font-family:sans-serif;">
      <strong style="color:#ea580c;font-size:14px;">🚴 ${escapeHtml(vehicle.id)} · ${escapeHtml(dispatch.code)}</strong><br>
      <span style="display:inline-block;padding:2px 6px;border-radius:8px;font-size:10px;font-weight:bold;background:#fef3c7;color:#b45309;margin:3px 0;">
        ĐANG ĐIỀU PHỐI ẢO (${pct}% · còn ~${etaSec}s)
      </span><br>
      <b>Tuyến:</b> ${escapeHtml(dispatch.sourceName)} → ${escapeHtml(dispatch.destinationName)}<br>
      <b>Quãng đường:</b> ${dispatch.totalDistanceKm.toFixed(2)} km<br>
      <b>Mức pin:</b> <strong>${vehicle.battery}%</strong> <small style="color:#d97706;">(−${drained}% · ${vehicle.batteryCapacityKwh} kWh)</small><br>
      <small style="color:#64748b;">GPS: ${vehicle.latitude.toFixed(5)}, ${vehicle.longitude.toFixed(5)}</small>
    </div>
  `;
}

function createEntityMarkerIcon(leaflet, entity, isSelected) {
  const toneClass = (entity.status === "broken" || entity.status === "broken_midroute")
    ? "sim-pin-broken"
    : entity.status === "out_of_battery" || entity.status === "rejected_trust"
      ? "sim-pin-dead"
      : entity.status === "low_battery" || entity.status === "queued_charging" || entity.status === "waiting_bike"
        ? "sim-pin-low"
        : entity.status === "charging" || entity.status === "arrived"
          ? "sim-pin-arrived"
          : entity.kind === "parking"
            ? "sim-pin-private"
            : "sim-pin-moving";
  const selectedClass = isSelected ? "sim-pin-selected" : "";
  const badgeText = entity.status === "broken_midroute"
    ? "HỎNG"
    : entity.status === "broken"
      ? "VỀ HUB"
      : entity.status === "rejected_trust"
        ? "KHÓA"
        : entity.status === "charging"
          ? `⚡${entity.battery}%`
          : entity.status === "queued_charging"
            ? `⏳${entity.battery}%`
            : entity.status === "waiting_bike"
              ? "CHỜ XE"
              : entity.status === "out_of_battery"
                ? "0%"
                : entity.vehicleCode === "ĐI BỘ"
                  ? "BỘ"
                  : `${entity.battery}%`;
  return leaflet.divIcon({
    className: "sim-entity-icon-wrapper",
    html: `
      <div class="sim-entity-pin ${toneClass} ${selectedClass}" title="${escapeHtml(entity.accountName)} · ${escapeHtml(entity.vehicleCode)} · Trạng thái: ${escapeHtml(entity.status)} · Uy tín ${entity.trustScore}đ">
        <span class="sim-entity-ring"></span>
        <span class="sim-entity-dot"><b>${escapeHtml(badgeText)}</b></span>
      </div>
    `,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
  });
}

export async function mountSandboxMap(liveHubs) {
  const element = document.getElementById("sandbox-leaflet-map");
  if (!element) return;
  const [leaflet] = await Promise.all([loadLeaflet(), ensureRoadGraphLoaded()]);
  if (!element.isConnected) return;

  if (!sandboxRuntime.initialized) {
    await resetSandboxToCleanState(liveHubs);
  }

  if (sandboxMap && sandboxMapElement !== element) {
    sandboxMap.remove();
    sandboxMap = undefined;
    dispatchLayerGroup = undefined;
    activeDispatchMarkers.clear();
  }

  if (!sandboxMap) {
    sandboxMap = leaflet.map(element, { scrollWheelZoom: false });
    sandboxMap.setView([10.8782, 106.8002], 15);
    sandboxMapElement = element;
    leaflet.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(sandboxMap);

    zoneLayerGroup = leaflet.layerGroup().addTo(sandboxMap);
    routeLayerGroup = leaflet.layerGroup().addTo(sandboxMap);
    hubLayerGroup = leaflet.layerGroup().addTo(sandboxMap);
    entityLayerGroup = leaflet.layerGroup().addTo(sandboxMap);
    dispatchLayerGroup = leaflet.layerGroup().addTo(sandboxMap);

    bindMapDragAndDropEvents(leaflet, element);
  }

  sandboxMap.invalidateSize();
  syncSandboxLayersAndDOM();
  ensureSimulationLoop();
}

function bindMapDragAndDropEvents(leaflet, element) {
  element.addEventListener("dragover", (event) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    const rect = element.getBoundingClientRect();
    const point = leaflet.point(event.clientX - rect.left, event.clientY - rect.top);
    const latlng = sandboxMap.containerPointToLatLng(point);
    const radius = Number(sandboxRuntime.spawnConfig.radiusMeters) || 320;
    if (!dragPreviewCircle) {
      dragPreviewCircle = leaflet.circle(latlng, {
        radius,
        color: "#3c50e0",
        weight: 2,
        dashArray: "6 4",
        fillColor: "#3c50e0",
        fillOpacity: 0.16,
      }).addTo(sandboxMap);
    } else {
      dragPreviewCircle.setLatLng(latlng);
      dragPreviewCircle.setRadius(radius);
    }
  });

  element.addEventListener("dragleave", () => {
    if (dragPreviewCircle && !dragStartLatLng) {
      dragPreviewCircle.remove();
      dragPreviewCircle = undefined;
    }
  });

  element.addEventListener("drop", (event) => {
    event.preventDefault();
    if (dragPreviewCircle) {
      dragPreviewCircle.remove();
      dragPreviewCircle = undefined;
    }
    const rect = element.getBoundingClientRect();
    const point = leaflet.point(event.clientX - rect.left, event.clientY - rect.top);
    const latlng = sandboxMap.containerPointToLatLng(point);
    readSpawnInputsFromDOM();
    spawnEntitiesInRadius({
      centerLat: latlng.lat,
      centerLng: latlng.lng,
      ...sandboxRuntime.spawnConfig,
    });
  });

  sandboxMap.on("mousedown", (event) => {
    if (!sandboxRuntime.drawMode) return;
    if (event.originalEvent?.target?.closest(".sim-entity-pin, .leaflet-control, .leaflet-popup")) return;
    sandboxMap.dragging.disable();
    dragStartLatLng = event.latlng;
    readSpawnInputsFromDOM();
    const initialRadius = Number(sandboxRuntime.spawnConfig.radiusMeters) || 280;
    if (dragPreviewCircle) dragPreviewCircle.remove();
    dragPreviewCircle = leaflet.circle(dragStartLatLng, {
      radius: initialRadius,
      color: "#3c50e0",
      weight: 2,
      dashArray: "6 4",
      fillColor: "#3c50e0",
      fillOpacity: 0.18,
    }).addTo(sandboxMap);
  });

  sandboxMap.on("mousemove", (event) => {
    if (!dragStartLatLng || !dragPreviewCircle) return;
    const dist = Math.round(haversineMeters(dragStartLatLng, event.latlng));
    if (dist > 45) {
      const clamped = Math.max(80, Math.min(1000, dist));
      dragPreviewCircle.setRadius(clamped);
      sandboxRuntime.spawnConfig.radiusMeters = clamped;
      const radiusInput = document.getElementById("sim-spawn-radius");
      const radiusLabel = document.getElementById("sim-spawn-radius-label");
      if (radiusInput) radiusInput.value = String(clamped);
      if (radiusLabel) radiusLabel.textContent = `${clamped}m`;
    }
  });

  sandboxMap.on("mouseup", () => {
    if (!dragStartLatLng) return;
    const center = dragStartLatLng;
    const finalRadius = dragPreviewCircle
      ? Math.round(dragPreviewCircle.getRadius())
      : (Number(sandboxRuntime.spawnConfig.radiusMeters) || 320);
    dragStartLatLng = undefined;
    if (dragPreviewCircle) {
      dragPreviewCircle.remove();
      dragPreviewCircle = undefined;
    }
    if (!sandboxRuntime.drawMode) sandboxMap.dragging.enable();
    readSpawnInputsFromDOM();
    sandboxRuntime.spawnConfig.radiusMeters = finalRadius;
    spawnEntitiesInRadius({
      centerLat: center.lat,
      centerLng: center.lng,
      ...sandboxRuntime.spawnConfig,
      radiusMeters: finalRadius,
    });
  });
}

export function readSpawnInputsFromDOM() {
  const countEl = document.getElementById("sim-spawn-count");
  const kindEl = document.getElementById("sim-spawn-kind");
  const minEl = document.getElementById("sim-spawn-bat-min");
  const maxEl = document.getElementById("sim-spawn-bat-max");
  const trustMinEl = document.getElementById("sim-spawn-trust-min");
  const trustMaxEl = document.getElementById("sim-spawn-trust-max");
  const radiusEl = document.getElementById("sim-spawn-radius");
  const condEl = document.getElementById("sim-spawn-condition");
  const sourceEl = document.getElementById("sim-spawn-source");
  const targetEl = document.getElementById("sim-spawn-target");

  if (countEl) sandboxRuntime.spawnConfig.count = Math.max(1, Math.min(50, Number(countEl.value) || 10));
  if (kindEl) {
    sandboxRuntime.spawnConfig.kind = kindEl.value;
    const sourceWrapper = document.getElementById("sim-source-hub-wrapper");
    const targetTitle = document.getElementById("sim-target-hub-title");
    const isShared = kindEl.value === "rental" || kindEl.value === "shared_bike" || kindEl.value === "pedestrian";
    const isChg = kindEl.value === "charging";
    if (sourceWrapper) {
      sourceWrapper.style.display = !isShared ? "none" : "";
    }
    if (targetTitle) {
      targetTitle.textContent = isChg
        ? "Hub đến cắm sạc"
        : (kindEl.value === "parking" || kindEl.value === "private_ev")
          ? "Hub đích gửi xe cá nhân"
          : "Hub đích (Trả xe dùng chung)";
    }
  }
  if (minEl) {
    const val = Number(minEl.value);
    sandboxRuntime.spawnConfig.batteryMin = minEl.value !== "" && Number.isFinite(val) ? Math.max(0, Math.min(100, val)) : 20;
  }
  if (maxEl) {
    const val = Number(maxEl.value);
    sandboxRuntime.spawnConfig.batteryMax = maxEl.value !== "" && Number.isFinite(val) ? Math.max(0, Math.min(100, val)) : 90;
  }
  if (trustMinEl) sandboxRuntime.spawnConfig.trustMin = Math.max(0, Math.min(100, Number(trustMinEl.value) ?? 80));
  if (trustMaxEl) sandboxRuntime.spawnConfig.trustMax = Math.max(0, Math.min(100, Number(trustMaxEl.value) ?? 100));
  if (radiusEl) sandboxRuntime.spawnConfig.radiusMeters = Math.max(60, Math.min(1000, Number(radiusEl.value) || 320));
  if (condEl) sandboxRuntime.spawnConfig.initialCondition = condEl.value;
  if (sourceEl) sandboxRuntime.spawnConfig.sourceHubId = sourceEl.value;
  if (targetEl) sandboxRuntime.spawnConfig.targetHubId = targetEl.value;
}

export function syncSandboxLayersAndDOM() {
  const leaflet = window.L;
  if (sandboxMap && leaflet && hubLayerGroup && zoneLayerGroup && entityLayerGroup && routeLayerGroup) {
    if (sandboxRuntime.drawMode) sandboxMap.dragging.disable();
    else sandboxMap.dragging.enable();

    zoneLayerGroup.clearLayers();
    for (const zone of sandboxRuntime.spawnZones) {
      leaflet.circle([zone.lat, zone.lng], {
        radius: zone.radiusMeters,
        color: "#6366f1",
        weight: 1.5,
        dashArray: "5 5",
        fillColor: "#6366f1",
        fillOpacity: 0.06,
      }).bindTooltip(`Vùng thả: ${zone.count} tài khoản (bám trên các trục đường trong R=${zone.radiusMeters}m)`).addTo(zoneLayerGroup);
    }

    const { byHubId: hubMetricsMap } = computeSandboxHubMetrics();
    hubLayerGroup.clearLayers();
    for (const hub of sandboxRuntime.hubs) {
      const m = hubMetricsMap.get(hub.id);
      const cap = m ? m.cap : hubCapacity(hub);
      const incoming = m ? m.incoming : 0;
      const color = cap > 80 ? "#dc2626" : cap < 20 ? "#d97706" : "#10b981";
      leaflet.circle([hub.latitude, hub.longitude], {
        radius: 95,
        color,
        weight: 1.5,
        fillColor: color,
        fillOpacity: 0.14,
      }).addTo(hubLayerGroup);

      const marker = leaflet.circleMarker([hub.latitude, hub.longitude], {
        radius: 10,
        color: "#ffffff",
        weight: 3,
        fillColor: color,
        fillOpacity: 1,
      });
      marker.bindPopup(
        `<strong>${escapeHtml(hub.name)}</strong><br>Mức lấp đầy: <b>${cap}%</b>${incoming > 0 ? ` <small>(gồm +${incoming} xe đang đến)</small>` : ""}<br>${hub.bikes} xe sẵn sàng · ${m ? m.parking : hub.parking} ô đỗ · ${hub.chargers} trụ sạc`,
      );
      marker.addTo(hubLayerGroup);
    }

    routeLayerGroup.clearLayers();
    for (const dispatch of sandboxRuntime.activeDispatches) {
      if (dispatch.status !== "in_transit" || !dispatch.waypoints?.length) continue;
      leaflet.polyline(
        dispatch.waypoints.map((p) => [p.latitude, p.longitude]),
        {
          color: "#ea580c",
          weight: 4,
          opacity: 0.78,
          dashArray: "8 6",
          lineCap: "round",
          lineJoin: "round",
        },
      ).addTo(routeLayerGroup);
    }

    const selected = sandboxRuntime.entities.find((e) => e.id === sandboxRuntime.selectedEntityId);
    if (selected && selected.path?.length > 1) {
      const remainingPath = [
        [selected.lat, selected.lng],
        ...selected.path.slice(selected.pathIndex + 1).map((p) => [p.lat, p.lng]),
      ];
      leaflet.polyline(remainingPath, {
        color: selected.status === "broken" || selected.status === "out_of_battery" ? "#dc2626" : "#3c50e0",
        weight: 4,
        opacity: 0.88,
        lineCap: "round",
        lineJoin: "round",
      }).addTo(routeLayerGroup);
    }

    entityLayerGroup.clearLayers();
    for (const entity of sandboxRuntime.entities) {
      const isSelected = entity.id === sandboxRuntime.selectedEntityId;
      const marker = leaflet.marker([entity.lat, entity.lng], {
        icon: createEntityMarkerIcon(leaflet, entity, isSelected),
        zIndexOffset: isSelected ? 900 : 300,
      });
      marker.on("click", () => {
        sandboxRuntime.selectedEntityId = entity.id;
        document.querySelectorAll(".sim-entity-row").forEach((row) => {
          row.classList.toggle("sim-entity-row-selected", row.dataset.id === entity.id);
        });
        syncSandboxLayersAndDOM();
        const targetRow = document.querySelector(`.sim-entity-row[data-id="${entity.id}"]`);
        if (targetRow) targetRow.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
      marker.addTo(entityLayerGroup);
    }

    if (dispatchLayerGroup) {
      const activeIds = new Set();
      for (const dispatch of sandboxRuntime.activeDispatches) {
        if (dispatch.status !== "in_transit") continue;
        for (const vehicle of dispatch.vehicles) {
          if (vehicle.status !== "in_transit" || vehicle.elapsedMs < 0) continue;
          activeIds.add(vehicle.id);
          const latLng = [vehicle.latitude, vehicle.longitude];
          const existing = activeDispatchMarkers.get(vehicle.id);
          if (existing) {
            existing.marker.setLatLng(latLng);
            if (existing.lastBattery !== vehicle.battery) {
              existing.marker.setIcon(createDispatchVehicleMarkerIcon(leaflet, vehicle));
              existing.lastBattery = vehicle.battery;
            }
            existing.marker.setPopupContent(formatDispatchVehiclePopup(dispatch, vehicle));
          } else {
            const marker = leaflet.marker(latLng, {
              icon: createDispatchVehicleMarkerIcon(leaflet, vehicle),
              zIndexOffset: 850,
            });
            marker.bindPopup(formatDispatchVehiclePopup(dispatch, vehicle));
            marker.addTo(dispatchLayerGroup);
            activeDispatchMarkers.set(vehicle.id, { marker, lastBattery: vehicle.battery });
          }
        }
      }
      for (const [vid, entry] of activeDispatchMarkers.entries()) {
        if (!activeIds.has(vid)) {
          dispatchLayerGroup.removeLayer(entry.marker);
          activeDispatchMarkers.delete(vid);
        }
      }
    }
  }

  updateSandboxDOMPanels();
}

function statusLabelForEntity(entity) {
  if (entity.status === "broken_midroute") return { text: "Hỏng giữa đường · Chờ thu hồi", cls: "status-red" };
  if (entity.status === "broken") return { text: "Báo hỏng về Hub (Khóa ô)", cls: "status-red" };
  if (entity.status === "out_of_battery") return { text: "Hết pin (0% · Chờ thu hồi)", cls: "status-red" };
  if (entity.status === "rejected_trust") return { text: "Tạm ngưng dịch vụ", cls: "status-red" };
  if (entity.status === "low_battery") return { text: "Pin yếu (<20% · Tìm trụ sạc)", cls: "status-amber" };
  if (entity.status === "queued_charging") return { text: `Hàng đợi sạc ưu tiên (${entity.battery}%)`, cls: "status-amber" };
  if (entity.status === "waiting_bike") return { text: "Xếp hàng chờ nhận xe", cls: "status-amber" };
  if (entity.status === "charging") return { text: `Đang sạc (${entity.battery}%)`, cls: "status-green" };
  if (entity.status === "arrived") return { text: "Đã hoàn tất tại Hub", cls: "status-green" };
  if (entity.phase === "walking_to_source") return { text: `Đi bộ đến ${entity.targetHubName}`, cls: "status-blue" };
  return { text: "Đang di chuyển trên đường", cls: "status-blue" };
}

function updateSandboxDOMPanels() {
  const activeDispatches = sandboxRuntime.activeDispatches.filter((d) => d.status === "in_transit");
  const incomingByHub = new Map();
  let inTransitDispatchVehicles = 0;
  for (const dispatch of activeDispatches) {
    const remaining = dispatch.vehicles.filter((v) => v.status === "in_transit").length;
    inTransitDispatchVehicles += remaining;
    if (remaining > 0) {
      incomingByHub.set(
        dispatch.destinationHubId,
        (incomingByHub.get(dispatch.destinationHubId) || 0) + remaining,
      );
    }
  }

  const statsBar = document.getElementById("sandbox-live-stats");
  if (statsBar) {
    const total = sandboxRuntime.entities.length;
    const moving = sandboxRuntime.entities.filter((e) => e.status === "moving").length;
    const lowBat = sandboxRuntime.entities.filter((e) => e.status === "low_battery" || e.status === "charging" || e.status === "queued_charging").length;
    const brokenRoad = sandboxRuntime.entities.filter((e) => e.status === "broken_midroute" || e.status === "out_of_battery").length;
    const brokenHub = sandboxRuntime.entities.filter((e) => e.status === "broken").length;
    const arrived = sandboxRuntime.entities.filter((e) => e.status === "arrived").length;
    statsBar.innerHTML = `
      <div class="sim-stat-pill"><span>Tổng tài khoản</span><b>${total}</b></div>
      <div class="sim-stat-pill"><span>Đang chạy trên đường</span><b class="text-primary">${moving}</b></div>
      <div class="sim-stat-pill"><span>Xe điều phối ảo</span><b style="color:#ea580c">${inTransitDispatchVehicles}</b></div>
      <div class="sim-stat-pill"><span>Sạc pin / Chờ sạc</span><b class="text-warning">${lowBat}</b></div>
      <div class="sim-stat-pill"><span>Sự cố hỏng / 0% pin</span><b class="text-danger">${brokenRoad + brokenHub}</b></div>
      <div class="sim-stat-pill"><span>Đã hoàn tất tại Hub</span><b class="text-success">${arrived}</b></div>
    `;
  }

  const hubsPanel = document.getElementById("sandbox-hubs-live");
  if (hubsPanel) {
    const { byHubId: hubMetricsMap } = computeSandboxHubMetrics();
    hubsPanel.innerHTML = sandboxRuntime.hubs.map((hub) => {
      const m = hubMetricsMap.get(hub.id);
      const cap = m ? m.cap : hubCapacity(hub);
      const st = cap > 80
        ? { text: "Dư xe", className: "status-red" }
        : cap < 20
          ? { text: "Thiếu xe", className: "status-amber" }
          : { text: "Ổn định", className: "status-green" };
      const incoming = m ? m.incoming : (incomingByHub.get(hub.id) || 0);
      return `
        <div class="sim-hub-card">
          <div class="sim-hub-head">
            <div>
              <b>${escapeHtml(hub.name)}${incoming > 0 ? `<span class="sim-incoming-badge">🚚 +${incoming} đang đến</span>` : ""}</b>
              <small>Trước mô phỏng: ${hub.beforeCapacity}% → Hiện tại: <strong>${cap}%</strong>${incoming > 0 ? " (gồm xe đang đến)" : ""}</small>
            </div>
            <span class="status-tag ${st.className}"><i></i>${st.text} · ${cap}%</span>
          </div>
          <div class="progress-track my-2"><i class="${st.className}" style="width:${Math.max(4, cap)}%"></i></div>
          <div class="sim-hub-controls">
            <div class="sim-hub-metric">
              <span>Xe: <b>${Math.min(hub.bikes, hub.totalBikes)}</b>/${Math.max(hub.bikes, hub.totalBikes)}</span>
              <div>
                <button type="button" class="sim-mini-btn" data-action="sim-hub-adjust" data-hub="${hub.id}" data-field="bikes" data-delta="-1">−</button>
                <button type="button" class="sim-mini-btn" data-action="sim-hub-adjust" data-hub="${hub.id}" data-field="bikes" data-delta="1">+</button>
              </div>
            </div>
            <div class="sim-hub-metric">
              <span>Ô đỗ: <b>${m ? m.parking : hub.parking}</b></span>
              <div>
                <button type="button" class="sim-mini-btn" data-action="sim-hub-adjust" data-hub="${hub.id}" data-field="parking" data-delta="-1">−</button>
                <button type="button" class="sim-mini-btn" data-action="sim-hub-adjust" data-hub="${hub.id}" data-field="parking" data-delta="1">+</button>
              </div>
            </div>
            <div class="sim-hub-metric">
              <span>Trụ sạc: <b>${hub.chargers}</b></span>
              <div>
                <button type="button" class="sim-mini-btn" data-action="sim-hub-adjust" data-hub="${hub.id}" data-field="chargers" data-delta="-1">−</button>
                <button type="button" class="sim-mini-btn" data-action="sim-hub-adjust" data-hub="${hub.id}" data-field="chargers" data-delta="1">+</button>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join("");
  }

  const inspectorPanel = document.getElementById("sandbox-entity-inspector");
  if (inspectorPanel) {
    const selected = sandboxRuntime.entities.find((e) => e.id === sandboxRuntime.selectedEntityId) || sandboxRuntime.entities[0];
    if (!selected) {
      inspectorPanel.innerHTML = '<p class="text-muted small mb-0">Chưa có tài khoản giả lập nào. Hãy kéo thả hoặc quét bán kính trên bản đồ để tạo.</p>';
    } else {
      sandboxRuntime.selectedEntityId = selected.id;
      const st = statusLabelForEntity(selected);
      const hubOpts = sandboxRuntime.hubs.map((h) => `<option value="${escapeHtml(h.id)}" ${h.id === selected.targetHubId ? "selected" : ""}>${escapeHtml(h.name)}</option>`).join("");
      const kindBadge = selected.kind === "rental"
        ? (selected.phase === "walking_to_source" ? "Thuê xe (Đang đi bộ đến Hub lấy xe)" : "Thuê xe dùng chung (Đang đi xe)")
        : selected.kind === "parking"
          ? "Xe cá nhân (Cần chỗ đỗ)"
          : "Xe điện (Cần cắm sạc)";
      inspectorPanel.innerHTML = `
        <div class="sim-inspector-header">
          <div>
            <span class="eyebrow">HỒ SƠ TÀI KHOẢN GIẢ LẬP · ${escapeHtml(selected.reservationCode)} · ${escapeHtml(kindBadge)}</span>
            <h4>${escapeHtml(selected.accountName)} · <small>${escapeHtml(selected.vehicleCode)} (${escapeHtml(selected.serviceName)})</small></h4>
            <small class="text-muted">Lộ trình: ${selected.routeDistanceKm} km (Timeout: ${selected.expectedDurationMinutes}p) · ${selected.destinationSlotHeld ? "Đã giữ chỗ Hub đích" : "Chưa giữ ô"} · ${selected.assignedBay ? `Vị trí cụ thể: <b class="text-primary">${selected.assignedBay}</b>` : "Ô vật lý: Chưa gán (cấp khi đến gần)"}</small>
          </div>
          <span class="status-tag ${st.cls}"><i></i>${st.text}</span>
        </div>
        <div class="sim-inspector-controls">
          <label>Mức pin: <b id="sim-inspector-bat-val">${selected.battery}%</b>
            <input type="range" min="0" max="100" value="${selected.battery}" data-entity-id="${selected.id}" id="sim-inspector-battery" />
          </label>
          <label>Điểm uy tín: <b id="sim-inspector-trust-val">${selected.trustScore}/100</b>
            <input type="range" min="0" max="100" value="${selected.trustScore}" data-entity-id="${selected.id}" id="sim-inspector-trust" />
          </label>
          <label>Hub đích (Tính lại đường bộ)
            <select id="sim-inspector-target" data-entity-id="${selected.id}">${hubOpts}</select>
          </label>
        </div>
        <div class="sim-inspector-actions">
          <button type="button" class="button button-outline sim-action-btn" data-action="sim-entity-status" data-id="${selected.id}" data-status="broken_midroute">Báo hỏng giữa đường (Chờ thu hồi)</button>
          <button type="button" class="button button-outline sim-action-btn" data-action="sim-entity-status" data-id="${selected.id}" data-status="broken">Báo hỏng về Hub (Khóa ô)</button>
          <button type="button" class="button button-outline sim-action-btn" data-action="sim-entity-status" data-id="${selected.id}" data-status="out_of_battery">Cạn pin 0% (Chờ thu hồi)</button>
          <button type="button" class="button button-outline sim-action-btn" data-action="sim-entity-status" data-id="${selected.id}" data-status="low_battery">Báo pin yếu (&lt;20%)</button>
          <button type="button" class="button button-outline sim-action-btn" data-action="sim-entity-status" data-id="${selected.id}" data-status="expired_penalty">Quá hạn giữ chỗ (-20đ uy tín)</button>
          <button type="button" class="button button-primary sim-action-btn" data-action="sim-entity-status" data-id="${selected.id}" data-status="moving">Khôi phục hành trình</button>
        </div>
      `;
    }
  }

  const listPanel = document.getElementById("sandbox-entity-list");
  if (listPanel) {
    const listSlice = sandboxRuntime.entities.slice(0, 35);
    const selected = sandboxRuntime.entities.find((e) => e.id === sandboxRuntime.selectedEntityId);
    if (selected && !listSlice.some((e) => e.id === selected.id)) {
      listSlice.unshift(selected);
    }
    listPanel.innerHTML = listSlice.map((entity) => {
      const st = statusLabelForEntity(entity);
      const activeCls = entity.id === sandboxRuntime.selectedEntityId ? "sim-entity-row-selected" : "";
      return `
        <div class="sim-entity-row ${activeCls}" data-action="sim-select-entity" data-id="${entity.id}">
          <div>
            <b>${escapeHtml(entity.accountName)} · <span class="text-secondary fw-normal">Uy tín ${entity.trustScore}đ</span></b>
            <small>${escapeHtml(entity.vehicleCode)} → ${escapeHtml(entity.targetHubName)} (${entity.routeDistanceKm} km)</small>
          </div>
          <div class="d-flex align-items-center gap-2">
            <span class="fw-bold ${entity.battery < 20 ? "text-danger" : "text-dark"}" style="font-size:12px">${entity.battery}%</span>
            <span class="status-tag ${st.cls}"><i></i>${st.text}</span>
          </div>
        </div>
      `;
    }).join("");
  }

  const recPanel = document.getElementById("sandbox-recommendation-box");
  if (recPanel) {
    const rec = sandboxRuntime.recommendation;
    const hasImbalance = rec.hasImbalance;
    const hasActionableTransfer = rec.quantity > 0;
    recPanel.className = `panel-card mt-3 sim-rec-banner ${hasImbalance ? "sim-rec-imbalance" : hasActionableTransfer ? "sim-rec-preventive" : "sim-rec-stable"}`;

    let tagHtml = "";
    if (hasImbalance) {
      if (rec.sourceCapacity > 80 && rec.destinationCapacity < 20) {
        tagHtml = '<span class="status-tag status-red"><i class="pulse-dot"></i>Phát hiện mất cân bằng mạng lưới (&gt;80% và &lt;20%)</span>';
      } else if (rec.sourceCapacity > 80) {
        tagHtml = '<span class="status-tag status-red"><i class="pulse-dot"></i>Phát hiện Hub quá tải (&gt;80%)</span>';
      } else {
        tagHtml = '<span class="status-tag status-amber"><i class="pulse-dot"></i>Phát hiện Hub thiếu xe (&lt;20%)</span>';
      }
    } else if (hasActionableTransfer) {
      tagHtml = '<span class="status-tag status-blue"><i class="pulse-dot"></i>Đề xuất điều phối ảo tối ưu cân bằng tải</span>';
    } else {
      tagHtml = '<span class="status-tag status-green"><i></i>Mạng lưới duy trì dải an toàn (40%–60%)</span>';
    }

    let recTitle = "";
    if (hasActionableTransfer) {
      if (rec.sourceCapacity > 80 && rec.destinationCapacity < 20) {
        recTitle = `⚠️ Đề xuất điều chuyển ${rec.quantity} xe: ${escapeHtml(rec.sourceName)} (${rec.sourceCapacity}%) → ${escapeHtml(rec.destinationName)} (${rec.destinationCapacity}%)`;
      } else if (rec.sourceCapacity > 80) {
        recTitle = `⚠️ Giảm tải quá hạn: Điều chuyển ${rec.quantity} xe từ ${escapeHtml(rec.sourceName)} (${rec.sourceCapacity}%) → ${escapeHtml(rec.destinationName)} (${rec.destinationCapacity}%)`;
      } else if (hasImbalance) {
        recTitle = `⚠️ Chi viện thiếu xe: Điều chuyển ${rec.quantity} xe từ ${escapeHtml(rec.sourceName)} (${rec.sourceCapacity}%) → ${escapeHtml(rec.destinationName)} (${rec.destinationCapacity}%)`;
      } else {
        recTitle = `⚡ Đề xuất điều phối ảo: Điều chuyển ${rec.quantity} xe từ ${escapeHtml(rec.sourceName)} (${rec.sourceCapacity}%) → ${escapeHtml(rec.destinationName)} (${rec.destinationCapacity}%)`;
      }
    } else if (hasImbalance) {
      recTitle = "⚠️ Mạng lưới chưa đủ điều kiện điều chuyển an toàn giữa các Hub";
    } else {
      recTitle = "Mạng lưới ổn định trong dải an toàn";
    }

    const activeDispatchesHtml = activeDispatches.length > 0 ? `
      <div class="sim-active-dispatches">
        ${activeDispatches.map((d) => {
          const avgProgress = Math.round(
            (d.vehicles.reduce((sum, v) => sum + (v.status === "in_transit" ? v.progress : 1), 0) / Math.max(1, d.vehicles.length)) * 100,
          );
          const maxRemainingMs = d.vehicles.reduce((maxMs, v) => {
            if (v.status !== "in_transit") return maxMs;
            const rem = Math.max(0, v.durationMs - v.elapsedMs);
            return Math.max(maxMs, rem);
          }, 0);
          const etaSec = Math.ceil(maxRemainingMs / (1000 * sandboxRuntime.speedMultiplier));
          const avgBattery = Math.round(
            d.vehicles.reduce((sum, v) => sum + v.battery, 0) / Math.max(1, d.vehicles.length),
          );
          return `
            <div class="sim-dispatch-progress-row">
              <div class="sim-dispatch-progress-head">
                <div>
                  <strong style="color:#c2410c;">🚚 ${escapeHtml(d.code)}</strong>:
                  <b>${escapeHtml(d.sourceName)}</b> → <b>${escapeHtml(d.destinationName)}</b>
                  <span class="text-secondary">(${d.totalDistanceKm.toFixed(2)} km · Đã tới ${d.arrivedCount}/${d.quantity} xe · Pin TB ${avgBattery}%)</span>
                </div>
                <span class="status-tag status-amber"><i class="pulse-dot"></i> ${avgProgress}% · còn ~${etaSec}s</span>
              </div>
              <div class="progress-track"><i class="status-amber" style="width:${Math.max(4, avgProgress)}%"></i></div>
            </div>
          `;
        }).join("")}
      </div>
    ` : "";

    recPanel.innerHTML = `
      <div class="d-flex align-items-center justify-content-between flex-wrap gap-3">
        <div>
          <div class="d-flex align-items-center gap-2 mb-1">
            <span class="eyebrow mb-0">KHUYẾN NGHỊ ĐIỀU PHỐI TỰ ĐỘNG THEO THỜI GIAN THỰC</span>
            ${tagHtml}
          </div>
          <h3 class="h6 fw-bold mb-1">${recTitle}</h3>
          <p class="mb-0 text-secondary small">${escapeHtml(rec.reason)}</p>
        </div>
        ${hasActionableTransfer ? `
        <div class="d-flex align-items-center gap-2 flex-wrap">
          <button type="button" class="button button-soft" data-action="exec-sandbox-dispatch" data-source="${escapeHtml(rec.sourceHubId)}" data-destination="${escapeHtml(rec.destinationHubId)}" data-quantity="${rec.quantity}">
            ⚡ Thực thi điều phối ảo (Sandbox)
          </button>
          <button type="button" class="button button-primary" data-action="apply-sandbox-dispatch" data-source="${escapeHtml(rec.sourceHubId)}" data-destination="${escapeHtml(rec.destinationHubId)}" data-quantity="${rec.quantity}">
            📋 Chuyển sang lệnh điều phối thực tế →
          </button>
        </div>` : `
        <button type="button" class="button button-outline" data-action="apply-sandbox-dispatch" data-source="${escapeHtml(rec.sourceHubId || 'metro')}" data-destination="${escapeHtml(rec.destinationHubId || 'services')}" data-quantity="2">
          📋 Mở trang điều phối thực tế →
        </button>`}
      </div>
      ${activeDispatchesHtml}
    `;
  }

  const logPanel = document.getElementById("sandbox-event-logs");
  if (logPanel) {
    logPanel.innerHTML = sandboxRuntime.logs.slice(0, 14).map((item) => `
      <div class="sim-log-item sim-log-${item.level}">
        <span class="sim-log-time">${escapeHtml(item.time)}</span>
        <span class="sim-log-text">${escapeHtml(item.message)}</span>
      </div>
    `).join("");
  }
}

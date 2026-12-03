import { readFile } from "node:fs/promises";
import mqtt from "mqtt";

const config = JSON.parse(await readFile(new URL("../config.json", import.meta.url), "utf8"));
const brokerUrl = process.env.MQTT_URL || "mqtt://mosquitto:1883";
const client = mqtt.connect(brokerUrl, { reconnectPeriod: 3000, connectTimeout: 10_000 });

client.on("connect", () => {
  process.stdout.write(`Virtual vehicle simulator connected to ${brokerUrl} (loaded ${config.vehicles.length} vehicles)\n`);
});
client.on("error", (error) => {
  process.stderr.write(`Simulator MQTT error: ${error.message}\n`);
});

function randomBetween(minimum, maximum) {
  return Math.round((minimum + Math.random() * (maximum - minimum)) * 100) / 100;
}

function haversineDist(p1, p2) {
  const R = 6371; // km
  const dLat = (p2.latitude - p1.latitude) * Math.PI / 180;
  const dLon = (p2.longitude - p1.longitude) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(p1.latitude * Math.PI / 180) * Math.cos(p2.latitude * Math.PI / 180)
    * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function interpolateAlongPolyline(segments, totalDistanceKm, progress) {
  if (progress <= 0 || !segments.length) return { ...segments[0].from };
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

const BASE_DRAIN_MINUTES_AT_075_KWH = 6;
const DRAIN_PERCENT_PER_KM = Number.isFinite(config.drainPercentPerKm) ? config.drainPercentPerKm : 8.0;
const vehicles = config.vehicles.map((vehicle) => {
  const batteryCapacityKwh = Number.isFinite(vehicle.batteryCapacityKwh)
    ? vehicle.batteryCapacityKwh
    : 0.75;
  const drainIntervalMs = (batteryCapacityKwh / 0.75) * BASE_DRAIN_MINUTES_AT_075_KWH * 60_000;
  const drainIntervalTicks = Math.max(1, Math.round(drainIntervalMs / config.publishIntervalMs));
  return {
    ...vehicle,
    batteryCapacityKwh,
    drainIntervalTicks,
    ticks: 0,
    inTransit: null,
  };
});

const chargingSessions = new Map();
const activeDispatches = new Map();

function publishChargeTelemetry(session, status) {
  const telemetry = {
    sessionId: session.sessionId,
    vehicleKind: session.vehicleKind,
    vehicleId: session.vehicleId,
    deviceId: session.deviceId,
    battery: session.battery,
    targetBattery: session.targetBattery,
    batteryCapacityKwh: session.batteryCapacityKwh,
    chargerPowerKw: session.chargerPowerKw,
    chargerEfficiency: session.chargerEfficiency,
    status,
  };
  client.publish(
    `hubly/charging/telemetry/${session.sessionId}`,
    JSON.stringify(telemetry),
    { qos: 1 },
    (error) => {
      if (error) process.stderr.write(`Charge telemetry failed for ${session.sessionId}: ${error.message}\n`);
    },
  );
}

client.on("connect", () => {
  client.subscribe([
    "hubly/charging/command/start/+",
    "hubly/dispatch/start",
    "hubly/dispatch/cancel/+",
    "hubly/dispatch/vehicle-update",
  ], { qos: 1 }, (error) => {
    if (error) process.stderr.write(`Command subscribe failed: ${error.message}\n`);
  });
});

client.on("message", (topic, message) => {
  const topicStr = topic.toString();

  // 1. Lệnh sạc pin (Charging Command)
  if (topicStr.startsWith("hubly/charging/command/start/")) {
    const topicSessionId = topicStr.split("/").at(-1);
    if (!message.length) {
      chargingSessions.delete(topicSessionId);
      return;
    }
    try {
      const command = JSON.parse(message.toString());
      if (command.sessionId !== topicSessionId
        || !["fleet", "owned"].includes(command.vehicleKind)
        || (command.vehicleKind === "fleet" && typeof command.vehicleId !== "string")
        || (command.vehicleKind === "owned" && typeof command.deviceId !== "string")
        || !Number.isInteger(command.battery) || command.battery < 0 || command.battery > 100
        || !Number.isInteger(command.targetBattery) || command.targetBattery < 1 || command.targetBattery > 100
        || !Number.isFinite(command.batteryCapacityKwh)
        || command.batteryCapacityKwh < 0.5 || command.batteryCapacityKwh > 1) {
        throw new TypeError("Charging command fields are invalid.");
      }
      if (chargingSessions.has(command.sessionId)) return;
      const session = {
        sessionId: command.sessionId,
        vehicleKind: command.vehicleKind,
        vehicleId: command.vehicleId ?? null,
        deviceId: command.deviceId ?? null,
        battery: command.battery,
        batteryExact: command.battery,
        lastPublishedBattery: command.battery,
        lastPublishedAt: Date.now(),
        targetBattery: command.targetBattery,
        batteryCapacityKwh: command.batteryCapacityKwh,
        chargerPowerKw: command.chargerPowerKw ?? randomBetween(0.5, 1),
        chargerEfficiency: command.chargerEfficiency ?? randomBetween(0.6, 0.9),
        lastUpdatedAt: Date.now(),
      };
      chargingSessions.set(session.sessionId, session);
      publishChargeTelemetry(session, session.battery >= session.targetBattery ? "completed" : "charging");
    } catch (error) {
      process.stderr.write(`Rejected malformed charging command: ${error.message}\n`);
    }
    return;
  }

  // 2. Lệnh bắt đầu điều phối xe di chuyển theo tuyến đường OpenStreetMap
  if (topicStr === "hubly/dispatch/start") {
    try {
      const command = JSON.parse(message.toString());
      if (!command.dispatchId || !Array.isArray(command.vehicleIds)) {
        throw new TypeError("Invalid dispatch start command format.");
      }
      const waypoints = command.waypoints && command.waypoints.length > 1
        ? command.waypoints
        : [command.origin, command.destination].filter(Boolean);

      let totalDistanceKm = 0;
      const segments = [];
      for (let i = 0; i < waypoints.length - 1; i += 1) {
        const len = haversineDist(waypoints[i], waypoints[i + 1]);
        totalDistanceKm += len;
        segments.push({ from: waypoints[i], to: waypoints[i + 1], len, cum: totalDistanceKm });
      }
      if (totalDistanceKm === 0) totalDistanceKm = 0.001;

      const durationMs = command.durationMs || 25_000;
      activeDispatches.set(command.dispatchId, {
        dispatchId: command.dispatchId,
        vehicleIds: new Set(command.vehicleIds),
        arrivedVehicleIds: new Set(),
        destinationHubId: command.destinationHubId,
        destination: waypoints[waypoints.length - 1],
      });

      for (const vehicleId of command.vehicleIds) {
        const vehicle = vehicles.find((v) => v.id === vehicleId);
        if (vehicle) {
          // Tính toán mức tiêu hao pin thực tế theo chiều dài quãng đường (km) và dung lượng pin (kWh)
          const capacityRatio = 0.75 / (vehicle.batteryCapacityKwh || 0.75);
          const totalTripDrain = Math.max(
            3,
            Math.round(totalDistanceKm * capacityRatio * DRAIN_PERCENT_PER_KM),
          );

          vehicle.inTransit = {
            dispatchId: command.dispatchId,
            sourceHubId: command.sourceHubId,
            destinationHubId: command.destinationHubId,
            waypoints,
            segments,
            totalDistanceKm,
            destination: waypoints[waypoints.length - 1],
            startTime: Date.now(),
            durationMs,
            startBattery: vehicle.battery,
            totalTripDrain,
          };
          process.stdout.write(`Simulator: Vehicle ${vehicle.id} started transit (${totalDistanceKm.toFixed(2)} km, est. drain -${totalTripDrain}%) along OpenStreetMap path -> ${command.destinationHubId}\n`);
        }
      }
    } catch (error) {
      process.stderr.write(`Rejected malformed dispatch start command: ${error.message}\n`);
    }
    return;
  }

  // 3. Lệnh hủy / kết thúc sớm điều phối (Dispatch Cancel / Manual Complete)
  if (topicStr.startsWith("hubly/dispatch/cancel/")) {
    const dispatchId = topicStr.split("/").at(-1);
    let arrivedDestination = null;
    if (message.length) {
      try {
        arrivedDestination = JSON.parse(message.toString())?.arrivedDestination || null;
      } catch {
        arrivedDestination = null;
      }
    }
    activeDispatches.delete(dispatchId);
    for (const vehicle of vehicles) {
      if (vehicle.inTransit?.dispatchId === dispatchId) {
        if (arrivedDestination && Number.isFinite(arrivedDestination.latitude) && Number.isFinite(arrivedDestination.longitude)) {
          vehicle.latitude = arrivedDestination.latitude;
          vehicle.longitude = arrivedDestination.longitude;
          if (arrivedDestination.hubId) vehicle.hubId = arrivedDestination.hubId;
        }
        vehicle.inTransit = null;
      }
    }
    return;
  }

  // 4. Lệnh dừng khẩn cấp hoặc chuyển hướng giữa đường cho từng xe (hỏng xe / cạn pin / chuyển hướng đi sạc)
  if (topicStr === "hubly/dispatch/vehicle-update") {
    try {
      const cmd = JSON.parse(message.toString());
      const vehicle = vehicles.find((v) => v.id === cmd.vehicleId);
      const oldId = cmd.dispatchId || cmd.oldDispatchId || vehicle?.inTransit?.dispatchId;

      if (oldId && activeDispatches.has(oldId)) {
        const oldDsp = activeDispatches.get(oldId);
        oldDsp.vehicleIds.delete(cmd.vehicleId);
        oldDsp.arrivedVehicleIds.delete(cmd.vehicleId);
        if (oldDsp.vehicleIds.size === 0) {
          activeDispatches.delete(oldId);
        } else if (oldDsp.arrivedVehicleIds.size >= oldDsp.vehicleIds.size) {
          client.publish(
            "hubly/dispatch/arrived",
            JSON.stringify({
              dispatchId: oldId,
              destinationHubId: oldDsp.destinationHubId,
              vehicleIds: Array.from(oldDsp.vehicleIds),
            }),
            { qos: 1 },
          );
          activeDispatches.delete(oldId);
        }
      }

      if (!vehicle) return;

      if (cmd.action === "stop") {
        vehicle.inTransit = null;
        process.stdout.write(`Simulator: Vehicle ${vehicle.id} stopped mid-route due to breakdown/incident.\n`);
      } else if (cmd.action === "reroute" && cmd.newDispatchId && Array.isArray(cmd.waypoints) && cmd.waypoints.length > 1) {
        let totalDistanceKm = 0;
        const segments = [];
        for (let i = 0; i < cmd.waypoints.length - 1; i += 1) {
          const len = haversineDist(cmd.waypoints[i], cmd.waypoints[i + 1]);
          totalDistanceKm += len;
          segments.push({ from: cmd.waypoints[i], to: cmd.waypoints[i + 1], len, cum: totalDistanceKm });
        }
        if (totalDistanceKm === 0) totalDistanceKm = 0.001;
        const capacityRatio = 0.75 / (vehicle.batteryCapacityKwh || 0.75);
        const totalTripDrain = Math.max(
          2,
          Math.round(totalDistanceKm * capacityRatio * DRAIN_PERCENT_PER_KM),
        );
        activeDispatches.set(cmd.newDispatchId, {
          dispatchId: cmd.newDispatchId,
          vehicleIds: new Set([vehicle.id]),
          arrivedVehicleIds: new Set(),
          destinationHubId: cmd.destinationHubId,
          destination: cmd.waypoints[cmd.waypoints.length - 1],
        });
        vehicle.inTransit = {
          dispatchId: cmd.newDispatchId,
          sourceHubId: cmd.sourceHubId || "divert",
          destinationHubId: cmd.destinationHubId,
          waypoints: cmd.waypoints,
          segments,
          totalDistanceKm,
          destination: cmd.waypoints[cmd.waypoints.length - 1],
          startTime: Date.now(),
          durationMs: cmd.durationMs || 20_000,
          startBattery: vehicle.battery,
          totalTripDrain,
        };
        process.stdout.write(`Simulator: Vehicle ${vehicle.id} rerouted mid-transit -> ${cmd.destinationHubId} (${totalDistanceKm.toFixed(2)} km)\n`);
      }
    } catch (error) {
      process.stderr.write(`Rejected malformed dispatch vehicle-update command: ${error.message}\n`);
    }
  }
});

const interval = setInterval(() => {
  if (!client.connected) return;
  const now = Date.now();

  const chargingVehicleIds = new Set(
    [...chargingSessions.values()]
      .filter((session) => session.vehicleKind === "fleet")
      .map((session) => session.vehicleId),
  );

  for (const vehicle of vehicles) {
    if (chargingVehicleIds.has(vehicle.id)) continue;

    const wasInTransit = Boolean(vehicle.inTransit);

    // Nếu xe đang đỗ tại trạm (không di chuyển), tiêu hao pin chế độ chờ (standby)
    if (!wasInTransit) {
      vehicle.ticks += 1;
      if (vehicle.ticks % vehicle.drainIntervalTicks === 0 && vehicle.battery > 5) {
        vehicle.battery -= 1;
      }
    }

    let lat = vehicle.latitude;
    let lon = vehicle.longitude;

    if (vehicle.inTransit) {
      const {
        segments,
        totalDistanceKm,
        startTime,
        durationMs,
        dispatchId,
        destinationHubId,
        destination,
        startBattery,
        totalTripDrain,
      } = vehicle.inTransit;
      const elapsed = now - startTime;
      const progress = Math.min(1, Math.max(0, elapsed / durationMs));

      // Nội suy chính xác men theo từng đoạn đường OpenStreetMap
      const pos = interpolateAlongPolyline(segments, totalDistanceKm, progress);
      lat = Number(pos.latitude.toFixed(6));
      lon = Number(pos.longitude.toFixed(6));

      vehicle.latitude = lat;
      vehicle.longitude = lon;

      // Tiêu hao pin tỉ lệ thuận chính xác theo tiến trình quãng đường di chuyển
      const currentDrain = Math.round(totalTripDrain * progress);
      vehicle.battery = Math.max(5, startBattery - currentDrain);

      // Khi xe đã đến đích
      if (progress >= 1) {
        vehicle.latitude = destination.latitude;
        vehicle.longitude = destination.longitude;
        vehicle.hubId = destinationHubId;
        vehicle.battery = Math.max(5, startBattery - totalTripDrain);
        vehicle.inTransit = null;

        process.stdout.write(`Simulator: Vehicle ${vehicle.id} arrived at ${destinationHubId} (final battery: ${vehicle.battery}%)\n`);

        const dispatchInfo = activeDispatches.get(dispatchId);
        if (dispatchInfo) {
          dispatchInfo.arrivedVehicleIds.add(vehicle.id);
          if (dispatchInfo.arrivedVehicleIds.size >= dispatchInfo.vehicleIds.size) {
            client.publish(
              "hubly/dispatch/arrived",
              JSON.stringify({
                dispatchId,
                destinationHubId,
                vehicleIds: Array.from(dispatchInfo.vehicleIds),
              }),
              { qos: 1 },
            );
            activeDispatches.delete(dispatchId);
            process.stdout.write(`Simulator: Dispatch ${dispatchId} completed all arrivals at ${destinationHubId}.\n`);
          }
        }
      }
    }

    const telemetry = {
      latitude: lat,
      longitude: lon,
      battery: vehicle.battery,
      inMotion: wasInTransit,
    };

    client.publish(
      `hubly/telemetry/${vehicle.id}`,
      JSON.stringify(telemetry),
      { qos: 1 },
      (error) => {
        if (error) process.stderr.write(`Publish failed for ${vehicle.id}: ${error.message}\n`);
      },
    );
  }

  // Quản lý các phiên sạc pin mô phỏng (tích lũy chính xác phần thập phân để không bị mất tiến độ ở chu kỳ 2 giây)
  for (const [sessionId, session] of chargingSessions) {
    const elapsedHours = Math.max(0, now - session.lastUpdatedAt) / 3_600_000;
    const chargePercent = session.chargerPowerKw * session.chargerEfficiency
      * elapsedHours / session.batteryCapacityKwh * 100;
    session.batteryExact = Math.min(session.targetBattery, session.batteryExact + chargePercent);
    session.battery = Math.min(session.targetBattery, Math.floor(session.batteryExact));
    session.lastUpdatedAt = now;
    const completed = session.battery >= session.targetBattery;
    const shouldPublish = completed
      || session.battery !== session.lastPublishedBattery
      || (now - session.lastPublishedAt) >= 30_000;
    if (shouldPublish) {
      session.lastPublishedBattery = session.battery;
      session.lastPublishedAt = now;
      publishChargeTelemetry(session, completed ? "completed" : "charging");
    }
    if (completed) {
      if (session.vehicleKind === "fleet") {
        const vehicle = vehicles.find((item) => item.id === session.vehicleId);
        if (vehicle) vehicle.battery = session.targetBattery;
      }
      chargingSessions.delete(sessionId);
    }
  }
}, config.publishIntervalMs);

function shutdown() {
  clearInterval(interval);
  client.end(false, {}, () => process.exit(0));
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

import { readFile } from "node:fs/promises";
import mqtt from "mqtt";

const config = JSON.parse(await readFile(new URL("../config.json", import.meta.url), "utf8"));
const brokerUrl = process.env.MQTT_URL || "mqtt://mosquitto:1883";
const client = mqtt.connect(brokerUrl, { reconnectPeriod: 3000, connectTimeout: 10_000 });

client.on("connect", () => {
  process.stdout.write(`Virtual vehicle simulator connected to ${brokerUrl}\n`);
});
client.on("error", (error) => {
  process.stderr.write(`Simulator MQTT error: ${error.message}\n`);
});

function randomBetween(minimum, maximum) {
  return Math.round((minimum + Math.random() * (maximum - minimum)) * 100) / 100;
}

const BASE_DRAIN_MINUTES_AT_075_KWH = 6;
const vehicles = config.vehicles.map((vehicle) => {
  const batteryCapacityKwh = Number.isFinite(vehicle.batteryCapacityKwh)
    ? vehicle.batteryCapacityKwh
    : randomBetween(0.5, 1);
  const drainIntervalMs = (batteryCapacityKwh / 0.75) * BASE_DRAIN_MINUTES_AT_075_KWH * 60_000;
  const drainIntervalTicks = Math.max(1, Math.round(drainIntervalMs / config.publishIntervalMs));
  return {
    ...vehicle,
    batteryCapacityKwh,
    drainIntervalTicks,
    ticks: 0,
  };
});
const chargingSessions = new Map();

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
  client.subscribe("hubly/charging/command/start/+", { qos: 1 }, (error) => {
    if (error) process.stderr.write(`Charging command subscribe failed: ${error.message}\n`);
  });
});

client.on("message", (topic, message) => {
  if (!topic.toString().startsWith("hubly/charging/command/start/")) return;
  const topicSessionId = topic.toString().split("/").at(-1);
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
});

const interval = setInterval(() => {
  if (!client.connected) return;
  const chargingVehicleIds = new Set(
    [...chargingSessions.values()]
      .filter((session) => session.vehicleKind === "fleet")
      .map((session) => session.vehicleId),
  );
  for (const vehicle of vehicles) {
    if (chargingVehicleIds.has(vehicle.id)) continue;
    vehicle.ticks += 1;
    if (vehicle.ticks % vehicle.drainIntervalTicks === 0 && vehicle.battery > 5) vehicle.battery -= 1;
    const telemetry = {
      latitude: Number((vehicle.latitude + (Math.random() - 0.5) * 0.0004).toFixed(6)),
      longitude: Number((vehicle.longitude + (Math.random() - 0.5) * 0.0004).toFixed(6)),
      battery: vehicle.battery,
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

  const now = Date.now();
  for (const [sessionId, session] of chargingSessions) {
    const elapsedHours = Math.max(0, now - session.lastUpdatedAt) / 3_600_000;
    const chargePercent = session.chargerPowerKw * session.chargerEfficiency
      * elapsedHours / session.batteryCapacityKwh * 100;
    session.battery = Math.min(session.targetBattery, Math.floor(session.battery + chargePercent));
    session.lastUpdatedAt = now;
    const completed = session.battery >= session.targetBattery;
    publishChargeTelemetry(session, completed ? "completed" : "charging");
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

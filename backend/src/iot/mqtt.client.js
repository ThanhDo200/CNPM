import mqtt from "mqtt";
import { acceptTelemetry } from "../services/telemetry.service.js";
import {
  acceptChargingTelemetry,
  acceptOwnedVehicleTelemetry,
  resumeChargingSessions,
} from "../services/charging.service.js";
import { completeDispatch } from "../services/business.service.js";
import { setMqttClient } from "./mqtt.transport.js";

export function startMqttClient() {
  const client = mqtt.connect(process.env.MQTT_URL || "mqtt://mosquitto:1883", {
    reconnectPeriod: 3000,
    connectTimeout: 10_000,
  });
  setMqttClient(client);

  client.on("connect", () => {
    client.subscribe([
      "hubly/telemetry/+",
      "hubly/owned-telemetry/+",
      "hubly/charging/telemetry/+",
      "hubly/dispatch/arrived",
    ], { qos: 1 }, (error) => {
      if (error) {
        process.stderr.write(`MQTT subscribe error: ${error.message}\n`);
        return;
      }
      resumeChargingSessions().catch((err) => {
        process.stderr.write(`Charging session resume on MQTT connect failed: ${err.message}\n`);
      });
    });
  });

  client.on("message", (topic, message) => {
    const topicStr = topic.toString();

    // Xử lý sự kiện hoàn tất lộ trình di chuyển điều phối từ simulator
    if (topicStr === "hubly/dispatch/arrived") {
      try {
        const payload = JSON.parse(message.toString());
        if (payload?.dispatchId) {
          completeDispatch(payload.dispatchId)
            .then(() => {
              process.stdout.write(`Auto-completed dispatch ${payload.dispatchId} upon simulated arrival.\n`);
            })
            .catch((err) => {
              process.stderr.write(`Failed to auto-complete dispatch: ${err.message}\n`);
            });
        }
      } catch (err) {
        process.stderr.write(`Malformed dispatch arrival payload: ${err.message}\n`);
      }
      return;
    }

    const topicParts = topicStr.split("/");
    const topicType = topicParts[1];
    const id = topicParts.at(-1);
    try {
      const payload = JSON.parse(message.toString());
      const task = topicType === "owned-telemetry"
        ? acceptOwnedVehicleTelemetry(id, payload)
        : topicType === "charging"
          ? acceptChargingTelemetry(id, payload)
          : acceptTelemetry(id, payload);
      task.catch((error) => {
        process.stderr.write(`Telemetry write failed (${topic}): ${error.message}\n`);
      });
    } catch (error) {
      process.stderr.write(`Rejected malformed telemetry: ${error.message}\n`);
    }
  });

  client.on("error", (error) => {
    process.stderr.write(`MQTT connection error: ${error.message}\n`);
  });
  return client;
}

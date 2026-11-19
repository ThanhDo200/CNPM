import mqtt from "mqtt";
import { acceptTelemetry } from "../controllers/telemetry.controller.js";
import {
  acceptChargingTelemetry,
  acceptOwnedVehicleTelemetry,
} from "../services/charging.service.js";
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
    ], { qos: 1 }, (error) => {
      if (error) process.stderr.write(`MQTT subscribe error: ${error.message}\n`);
    });
  });

  client.on("message", (topic, message) => {
    const topicParts = topic.toString().split("/");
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

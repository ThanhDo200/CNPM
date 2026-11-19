let mqttClient;

export function setMqttClient(client) {
  mqttClient = client;
}

export function publishMqtt(topic, payload, options = {}) {
  if (!mqttClient?.connected) {
    return Promise.reject(new Error("MQTT client is not connected."));
  }
  return new Promise((resolve, reject) => {
    mqttClient.publish(topic, JSON.stringify(payload), { qos: 1, ...options }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

export function clearRetainedMqttMessage(topic) {
  if (!mqttClient?.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    mqttClient.publish(topic, "", { qos: 1, retain: true }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

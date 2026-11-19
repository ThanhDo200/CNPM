import { app, sessionStore } from "./app.js";
import { pool } from "./db/pool.js";
import { createBootstrapOperator } from "./controllers/auth.controller.js";
import { startMqttClient } from "./iot/mqtt.client.js";
import { runMigrations } from "./db/migrate.js";
import {
  autoProposeDispatches,
  expireReservations,
  monitorActiveTrips,
  promoteReservationQueues,
} from "./services/business.service.js";
import {
  expireQueuedChargingSessions,
  resumeChargingSessions,
  scheduleChargingQueues,
} from "./services/charging.service.js";

const port = Number(process.env.PORT || 3000);
const requiredSecrets = ["SESSION_SECRET", "PGPASSWORD"];
for (const name of requiredSecrets) {
  if (!process.env[name] || process.env[name].length < 16) {
    throw new Error(`${name} must be configured with at least 16 characters.`);
  }
}

async function start() {
  await pool.query("SELECT 1");
  await runMigrations();
  await createBootstrapOperator();
  const mqttClient = startMqttClient();
  await resumeChargingSessions().catch((error) => {
    process.stderr.write(`Initial charging session resume failed: ${error.message}\n`);
  });
  const reservationExpiryTimer = setInterval(() => {
    expireReservations()
      .then(promoteReservationQueues)
      .then(monitorActiveTrips)
      .catch((error) => {
        process.stderr.write(`Reservation expiry / trip monitor failed: ${error.message}\n`);
      });
  }, 30_000);
  reservationExpiryTimer.unref();
  const dispatchProposalTimer = setInterval(() => {
    autoProposeDispatches().catch((error) => {
      process.stderr.write(`Auto dispatch proposal failed: ${error.message}\n`);
    });
  }, 120_000);
  dispatchProposalTimer.unref();
  const chargingTimer = setInterval(() => {
    expireQueuedChargingSessions()
      .then(promoteReservationQueues)
      .then(scheduleChargingQueues)
      .catch((error) => {
        process.stderr.write(`Charging scheduler failed: ${error.message}\n`);
      });
  }, 15_000);
  chargingTimer.unref();
  const server = app.listen(port, "0.0.0.0", () => {
    process.stdout.write(`Hubly API listening on port ${port}\n`);
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(reservationExpiryTimer);
    clearInterval(dispatchProposalTimer);
    clearInterval(chargingTimer);
    mqttClient.end(true);
    server.close(() => {
      sessionStore.close()
        .then(() => pool.end())
        .catch((error) => {
          process.stderr.write(`Backend shutdown failed: ${error.message}\n`);
          process.exitCode = 1;
        });
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

start().catch((error) => {
  process.stderr.write(`Backend startup failed: ${error.message}\n`);
  process.exit(1);
});

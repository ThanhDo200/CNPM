import express from "express";
import session from "express-session";
import connectPgSimple from "connect-pg-simple";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { pool } from "./db/pool.js";
import { login, logout, me, register } from "./controllers/auth.controller.js";
import { listHubs, planRoadRoute, recommendRoute } from "./controllers/hubs.controller.js";
import { deleteCurrentLocation, saveCurrentLocation } from "./controllers/location.controller.js";
import {
  deleteOwnedVehicleRequest,
  getOwnedVehicles,
  postOwnedVehicle,
  postOwnedVehicleCharging,
  postOwnedVehicleLocation,
  postOwnedVehicleTelemetry,
  postPickupOwnedVehicle,
} from "./controllers/charging.controller.js";
import {
  approveDispatchRequest,
  cancelReservationRequest,
  completeDispatchRequest,
  completeReservationRequest,
  createTrip,
  createTrustCredit,
  endTrip,
  getDispatches,
  getIncidents,
  getOperatorVehicles,
  postDispatch,
  postOperatorVehicleBreakdown,
  postOperatorVehicleDivertCharging,
  rejectDispatchRequest,
  reportIncident,
  requestTripCharging,
  reserve,
  setIncidentStatus,
  simulateTripBattery,
  studentState,
  walletHistory,
} from "./controllers/business.controller.js";
import { requireAuth, requireOperator } from "./middleware/auth.middleware.js";

const PgSession = connectPgSimple(session);
export const app = express();
export const sessionStore = new PgSession({
  pool,
  tableName: "user_sessions",
  createTableIfMissing: true,
  pruneSessionInterval: 60 * 15,
});

app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(express.json({ limit: "16kb", strict: true }));
app.use(session({
  name: "hubly.sid",
  store: sessionStore,
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: "auto",
    sameSite: "lax",
    maxAge: 1000 * 60 * 60 * 24 * 7,
  },
}));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Bạn thao tác quá nhanh. Vui lòng thử lại sau." },
});
const deviceTelemetryLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});

app.get("/api/health/live", (_req, res) => res.json({ status: "ok" }));
app.get("/api/health/ready", async (_req, res, next) => {
  try {
    await pool.query("SELECT 1");
    res.json({ status: "ready" });
  } catch (error) {
    next(error);
  }
});
app.post("/api/auth/register", authLimiter, register);
app.post("/api/auth/login", authLimiter, login);
app.post("/api/auth/logout", logout);
app.get("/api/auth/me", async (req, res, next) => {
  if (!req.session?.userId) return me(req, res);
  try {
    const result = await pool.query(
      "SELECT id, email, display_name, role FROM users WHERE id = $1",
      [req.session.userId],
    );
    if (!result.rowCount) {
      req.session.destroy(() => {});
      return me(req, res);
    }
    req.user = result.rows[0];
    me(req, res);
  } catch (error) {
    next(error);
  }
});
app.get("/api/hubs", listHubs);
app.put("/api/users/me/location", requireAuth, saveCurrentLocation);
app.delete("/api/users/me/location", requireAuth, deleteCurrentLocation);
app.post("/api/routing/recommendation", requireAuth, recommendRoute);
app.post("/api/routing/road-route", requireAuth, planRoadRoute);
app.get("/api/users/me/state", requireAuth, studentState);
app.post("/api/reservations", requireAuth, reserve);
app.delete("/api/reservations/:id", requireAuth, cancelReservationRequest);
app.post("/api/reservations/:id/complete", requireAuth, completeReservationRequest);
app.post("/api/trips", requireAuth, createTrip);
app.post("/api/trips/:id/complete", requireAuth, endTrip);
app.post("/api/trips/:id/demo-low-battery", requireAuth, simulateTripBattery);
app.post("/api/trips/:id/charging-request", requireAuth, requestTripCharging);
app.get("/api/users/me/vehicles", requireAuth, getOwnedVehicles);
app.post("/api/users/me/vehicles", requireAuth, postOwnedVehicle);
app.delete("/api/users/me/vehicles/:id", requireAuth, deleteOwnedVehicleRequest);
app.post("/api/users/me/vehicles/:id/location", requireAuth, postOwnedVehicleLocation);
app.post("/api/users/me/vehicles/:id/charging", requireAuth, postOwnedVehicleCharging);
app.post("/api/users/me/vehicles/:id/pickup", requireAuth, postPickupOwnedVehicle);
app.post("/api/iot/vehicles/:deviceId/telemetry", deviceTelemetryLimiter, postOwnedVehicleTelemetry);
app.post("/api/wallet/demo-top-ups", requireAuth, createTrustCredit);
app.get("/api/wallet/transactions", requireAuth, walletHistory);
app.post("/api/incidents", requireAuth, reportIncident);
app.get("/api/operator/incidents", requireAuth, requireOperator, getIncidents);
app.patch("/api/operator/incidents/:id", requireAuth, requireOperator, setIncidentStatus);
app.get("/api/operator/vehicles", requireAuth, requireOperator, getOperatorVehicles);
app.post("/api/operator/vehicles/:id/breakdown", requireAuth, requireOperator, postOperatorVehicleBreakdown);
app.post("/api/operator/vehicles/:id/divert-charging", requireAuth, requireOperator, postOperatorVehicleDivertCharging);
app.get("/api/operator/dispatches", requireAuth, requireOperator, getDispatches);
app.post("/api/operator/dispatches", requireAuth, requireOperator, postDispatch);
app.post("/api/operator/dispatches/:id/approve", requireAuth, requireOperator, approveDispatchRequest);
app.post("/api/operator/dispatches/:id/reject", requireAuth, requireOperator, rejectDispatchRequest);
app.post("/api/operator/dispatches/:id/complete", requireAuth, requireOperator, completeDispatchRequest);

app.use("/api", (_req, res) => res.status(404).json({ error: "Không tìm thấy API." }));
app.use((error, _req, res, _next) => {
  process.stderr.write(`API request failed: ${error.message}\n`);
  if (res.headersSent) return;
  if (error.type === "entity.parse.failed") return res.status(400).json({ error: "Dữ liệu JSON không hợp lệ." });
  if (error.type === "entity.too.large") return res.status(413).json({ error: "Dữ liệu gửi lên quá lớn." });
  res.status(error.status || 500).json({ error: error.message && error.status ? error.message : "Máy chủ gặp lỗi. Vui lòng thử lại." });
});

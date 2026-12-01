CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================================
-- 1. USERS & SESSIONS
-- ============================================================================
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  display_name text NOT NULL,
  role text NOT NULL DEFAULT 'student' CHECK (role IN ('student', 'operator')),
  trust_score numeric(5, 2) NOT NULL DEFAULT 100 CHECK (trust_score BETWEEN 0 AND 100),
  wallet_balance bigint NOT NULL DEFAULT 0 CHECK (wallet_balance >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS trust_score numeric(5, 2) NOT NULL DEFAULT 100 CHECK (trust_score BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS wallet_balance bigint NOT NULL DEFAULT 0 CHECK (wallet_balance >= 0);
ALTER TABLE users
  ALTER COLUMN trust_score SET DEFAULT 100;

-- ============================================================================
-- 2. MOBILITY HUBS
-- ============================================================================
CREATE TABLE IF NOT EXISTS hubs (
  id text PRIMARY KEY,
  name text NOT NULL,
  area text NOT NULL,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  free_parking integer NOT NULL DEFAULT 0 CHECK (free_parking >= 0),
  free_chargers integer NOT NULL DEFAULT 0 CHECK (free_chargers >= 0)
);

-- ============================================================================
-- 3. SHARED FLEET VEHICLES & OWNED IOT VEHICLES
-- ============================================================================
CREATE TABLE IF NOT EXISTS vehicles (
  id text PRIMARY KEY,
  hub_id text NOT NULL REFERENCES hubs(id),
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  battery integer NOT NULL CHECK (battery BETWEEN 0 AND 100),
  battery_capacity_kwh numeric(4, 2) NOT NULL DEFAULT 0.75 CHECK (battery_capacity_kwh BETWEEN 0.50 AND 1.00),
  status text NOT NULL DEFAULT 'ready'
    CHECK (status IN ('ready', 'reserved', 'in_use', 'in_transit', 'low_battery', 'charging', 'maintenance', 'offline')),
  last_used_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE vehicles
  ADD COLUMN IF NOT EXISTS battery_capacity_kwh numeric(4, 2) NOT NULL DEFAULT 0.75 CHECK (battery_capacity_kwh BETWEEN 0.50 AND 1.00),
  ADD COLUMN IF NOT EXISTS last_used_at timestamptz;
ALTER TABLE vehicles ALTER COLUMN hub_id DROP NOT NULL;
ALTER TABLE vehicles DROP CONSTRAINT IF EXISTS vehicles_status_check;
ALTER TABLE vehicles ADD CONSTRAINT vehicles_status_check
  CHECK (status IN ('ready', 'reserved', 'in_use', 'in_transit', 'low_battery', 'charging', 'maintenance', 'offline'));

CREATE TABLE IF NOT EXISTS owned_vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id text NOT NULL UNIQUE,
  device_token_hash text NOT NULL,
  name text NOT NULL,
  hub_id text REFERENCES hubs(id),
  latitude double precision CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision CHECK (longitude BETWEEN -180 AND 180),
  battery integer NOT NULL DEFAULT 50 CHECK (battery BETWEEN 0 AND 100),
  battery_capacity_kwh numeric(4, 2) NOT NULL CHECK (battery_capacity_kwh BETWEEN 0.50 AND 1.00),
  status text NOT NULL DEFAULT 'ready'
    CHECK (status IN ('ready', 'low_battery', 'queued', 'charging', 'maintenance', 'offline')),
  last_seen_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE owned_vehicles ALTER COLUMN hub_id DROP NOT NULL;
CREATE INDEX IF NOT EXISTS owned_vehicles_owner_idx ON owned_vehicles(user_id, created_at DESC);

-- ============================================================================
-- 4. USER LOCATIONS & VEHICLE TELEMETRY
-- ============================================================================
CREATE TABLE IF NOT EXISTS user_locations (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vehicle_telemetry (
  id bigserial PRIMARY KEY,
  vehicle_id text NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  latitude double precision NOT NULL,
  longitude double precision NOT NULL,
  battery integer NOT NULL CHECK (battery BETWEEN 0 AND 100),
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS vehicle_telemetry_received_idx ON vehicle_telemetry(received_at);

-- ============================================================================
-- 5. RESERVATIONS & TRIPS (UC01, UC02, UC03)
-- ============================================================================
CREATE TABLE IF NOT EXISTS reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  hub_id text NOT NULL REFERENCES hubs(id),
  vehicle_id text REFERENCES vehicles(id),
  owned_vehicle_id uuid REFERENCES owned_vehicles(id) ON DELETE SET NULL,
  destination_hub_id text REFERENCES hubs(id),
  destination_parking_held boolean NOT NULL DEFAULT false,
  resource_kind text NOT NULL CHECK (resource_kind IN ('vehicle', 'parking', 'charging')),
  reservation_code text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'held'
    CHECK (status IN ('queued', 'held', 'cancelled', 'expired', 'started', 'completed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

ALTER TABLE reservations
  ADD COLUMN IF NOT EXISTS owned_vehicle_id uuid REFERENCES owned_vehicles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS destination_hub_id text REFERENCES hubs(id),
  ADD COLUMN IF NOT EXISTS destination_parking_held boolean NOT NULL DEFAULT false;
ALTER TABLE reservations DROP CONSTRAINT IF EXISTS reservations_status_check;
ALTER TABLE reservations ADD CONSTRAINT reservations_status_check
  CHECK (status IN ('queued', 'held', 'cancelled', 'expired', 'started', 'completed'));

DROP INDEX IF EXISTS reservations_one_held_per_user;
CREATE UNIQUE INDEX IF NOT EXISTS reservations_one_active_per_user
  ON reservations(user_id) WHERE status IN ('queued', 'held');
CREATE INDEX IF NOT EXISTS reservations_expiration_idx
  ON reservations(expires_at) WHERE status = 'held';
CREATE INDEX IF NOT EXISTS reservations_queue_order_idx
  ON reservations(hub_id, resource_kind, created_at) WHERE status = 'queued';

CREATE TABLE IF NOT EXISTS trips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  reservation_id uuid NOT NULL UNIQUE REFERENCES reservations(id),
  vehicle_id text NOT NULL REFERENCES vehicles(id),
  start_hub_id text NOT NULL REFERENCES hubs(id),
  destination_hub_id text NOT NULL REFERENCES hubs(id),
  destination_parking_held boolean NOT NULL DEFAULT false,
  expected_duration_minutes integer NOT NULL DEFAULT 15,
  anomaly_alerted boolean NOT NULL DEFAULT false,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  demo_low_battery boolean NOT NULL DEFAULT false,
  charging_requested boolean NOT NULL DEFAULT false
);

ALTER TABLE trips
  ADD COLUMN IF NOT EXISTS destination_parking_held boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS assigned_bay text,
  ADD COLUMN IF NOT EXISTS expected_duration_minutes integer NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS anomaly_alerted boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS trips_one_active_per_user
  ON trips(user_id) WHERE ended_at IS NULL;

-- ============================================================================
-- 6. SMART CHARGING SESSIONS (UC04, NIFR-01, NIFR-02, NIFR-05)
-- ============================================================================
CREATE TABLE IF NOT EXISTS charging_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hub_id text NOT NULL REFERENCES hubs(id),
  vehicle_id text REFERENCES vehicles(id),
  owned_vehicle_id uuid REFERENCES owned_vehicles(id),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('waiting_trip', 'queued', 'charging', 'completed', 'cancelled')),
  urgent boolean NOT NULL DEFAULT false,
  requested_at timestamptz NOT NULL DEFAULT now(),
  deadline_at timestamptz NOT NULL,
  started_at timestamptz,
  completed_at timestamptz,
  pickup_deadline_at timestamptz,
  overdue_penalized boolean NOT NULL DEFAULT false,
  battery_start integer NOT NULL CHECK (battery_start BETWEEN 0 AND 100),
  battery_current integer NOT NULL CHECK (battery_current BETWEEN 0 AND 100),
  target_battery integer NOT NULL CHECK (target_battery BETWEEN 1 AND 100),
  battery_capacity_kwh numeric(4, 2) NOT NULL CHECK (battery_capacity_kwh BETWEEN 0.50 AND 1.00),
  charger_power_kw numeric(3, 2) CHECK (charger_power_kw IS NULL OR charger_power_kw BETWEEN 0.50 AND 1.00),
  charger_efficiency numeric(3, 2) CHECK (charger_efficiency IS NULL OR charger_efficiency BETWEEN 0.60 AND 0.90),
  notification_sent_at timestamptz,
  CHECK ((vehicle_id IS NULL) <> (owned_vehicle_id IS NULL))
);

ALTER TABLE charging_sessions
  ADD COLUMN IF NOT EXISTS pickup_deadline_at timestamptz,
  ADD COLUMN IF NOT EXISTS overdue_penalized boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS charging_sessions_active_fleet_vehicle_idx
  ON charging_sessions(vehicle_id) WHERE vehicle_id IS NOT NULL AND status IN ('waiting_trip', 'queued', 'charging');
CREATE UNIQUE INDEX IF NOT EXISTS charging_sessions_active_owned_vehicle_idx
  ON charging_sessions(owned_vehicle_id) WHERE owned_vehicle_id IS NOT NULL AND status IN ('waiting_trip', 'queued', 'charging');
CREATE UNIQUE INDEX IF NOT EXISTS charging_sessions_one_active_owned_per_user_idx
  ON charging_sessions(user_id) WHERE owned_vehicle_id IS NOT NULL AND status IN ('queued', 'charging');
CREATE INDEX IF NOT EXISTS charging_sessions_queue_idx
  ON charging_sessions(hub_id, requested_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS charging_sessions_owner_idx
  ON charging_sessions(user_id, requested_at DESC);

-- ============================================================================
-- 7. WALLET TRANSACTIONS, INCIDENTS & DISPATCH ORDERS (UC05, UC07, UC08)
-- ============================================================================
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  transaction_code text NOT NULL UNIQUE,
  amount_vnd bigint NOT NULL CHECK (amount_vnd >= 1000),
  trust_points numeric(5, 2) NOT NULL CHECK (trust_points > 0 AND trust_points <= 100),
  kind text NOT NULL DEFAULT 'demo_top_up' CHECK (kind = 'demo_top_up'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_code text NOT NULL UNIQUE,
  user_id uuid REFERENCES users(id),
  assigned_to uuid REFERENCES users(id),
  vehicle_id text REFERENCES vehicles(id),
  hub_id text REFERENCES hubs(id),
  emergency_slot_held boolean NOT NULL DEFAULT false,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  location text NOT NULL,
  severity text NOT NULL DEFAULT 'warning' CHECK (severity IN ('critical', 'warning')),
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'in_progress', 'resolved')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE incidents
  ADD COLUMN IF NOT EXISTS vehicle_id text REFERENCES vehicles(id),
  ADD COLUMN IF NOT EXISTS hub_id text REFERENCES hubs(id),
  ADD COLUMN IF NOT EXISTS emergency_slot_held boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS emergency_slot_kind text CHECK (emergency_slot_kind IS NULL OR emergency_slot_kind IN ('parking', 'charger'));
CREATE INDEX IF NOT EXISTS incidents_created_idx ON incidents(created_at DESC);

CREATE TABLE IF NOT EXISTS dispatch_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_code text NOT NULL UNIQUE,
  source_hub_id text NOT NULL REFERENCES hubs(id),
  destination_hub_id text NOT NULL REFERENCES hubs(id),
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 12),
  destination_slots_held integer NOT NULL DEFAULT 0,
  rejection_reason text,
  status text NOT NULL DEFAULT 'proposed'
    CHECK (status IN ('proposed', 'approved', 'completed', 'cancelled')),
  created_by uuid NOT NULL REFERENCES users(id),
  approved_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  CHECK (source_hub_id <> destination_hub_id)
);

ALTER TABLE dispatch_orders
  ADD COLUMN IF NOT EXISTS destination_slots_held integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rejection_reason text;
ALTER TABLE dispatch_orders DROP CONSTRAINT IF EXISTS dispatch_orders_quantity_check;
ALTER TABLE dispatch_orders ADD CONSTRAINT dispatch_orders_quantity_check
  CHECK (quantity BETWEEN 1 AND 34);

CREATE TABLE IF NOT EXISTS dispatch_vehicles (
  dispatch_id uuid NOT NULL REFERENCES dispatch_orders(id),
  vehicle_id text NOT NULL REFERENCES vehicles(id),
  PRIMARY KEY (dispatch_id, vehicle_id),
  UNIQUE (vehicle_id, dispatch_id)
);
CREATE INDEX IF NOT EXISTS dispatch_orders_created_idx ON dispatch_orders(created_at DESC);

-- ============================================================================
-- 8. INITIAL SEED DATA (4 MOBILITY HUBS & 34 SHARED VEHICLES)
-- ============================================================================
INSERT INTO hubs (id, name, area, latitude, longitude, free_parking, free_chargers)
VALUES
  ('metro', 'Ga Metro ĐHQG', 'Cổng chính · Khu A', 10.88140, 106.80160, 2, 2),
  ('dorm', 'Ký túc xá khu A', 'Đường Tạ Quang Bửu', 10.87530, 106.79940, 8, 4),
  ('campus', 'Khu Đại học Bách Khoa', 'Tòa H1 · Làng Đại học', 10.87680, 106.80310, 7, 2),
  ('services', 'Khu dịch vụ trung tâm', 'Quảng trường trung tâm', 10.87820, 106.79580, 10, 4)
ON CONFLICT (id) DO NOTHING;

INSERT INTO vehicles (id, hub_id, latitude, longitude, battery, battery_capacity_kwh)
VALUES
  ('EB-101', 'metro', 10.88140, 106.80160, 91, 0.90),
  ('EB-102', 'dorm', 10.87530, 106.79940, 76, 0.75),
  ('EB-103', 'campus', 10.87680, 106.80310, 54, 0.55),
  ('EB-104', 'services', 10.87820, 106.79580, 83, 0.80)
ON CONFLICT (id) DO UPDATE SET battery_capacity_kwh = EXCLUDED.battery_capacity_kwh;

INSERT INTO vehicles (id, hub_id, latitude, longitude, battery)
VALUES
  ('EB-105', 'metro', 10.88140, 106.80160, 88),
  ('EB-106', 'metro', 10.88140, 106.80160, 85),
  ('EB-107', 'metro', 10.88140, 106.80160, 82),
  ('EB-108', 'metro', 10.88140, 106.80160, 79),
  ('EB-109', 'metro', 10.88140, 106.80160, 94),
  ('EB-110', 'metro', 10.88140, 106.80160, 73),
  ('EB-111', 'metro', 10.88140, 106.80160, 68),
  ('EB-112', 'metro', 10.88140, 106.80160, 90),
  ('EB-113', 'metro', 10.88140, 106.80160, 77),
  ('EB-114', 'metro', 10.88140, 106.80160, 64),
  ('EB-115', 'metro', 10.88140, 106.80160, 81),
  ('EB-116', 'metro', 10.88140, 106.80160, 86),
  ('EB-117', 'metro', 10.88140, 106.80160, 72),
  ('EB-118', 'metro', 10.88140, 106.80160, 69),
  ('EB-119', 'metro', 10.88140, 106.80160, 95),
  ('EB-120', 'metro', 10.88140, 106.80160, 61),
  ('EB-121', 'metro', 10.88140, 106.80160, 58),
  ('EB-122', 'dorm', 10.87530, 106.79940, 84),
  ('EB-123', 'dorm', 10.87530, 106.79940, 71),
  ('EB-124', 'dorm', 10.87530, 106.79940, 66),
  ('EB-125', 'dorm', 10.87530, 106.79940, 89),
  ('EB-126', 'dorm', 10.87530, 106.79940, 62),
  ('EB-127', 'dorm', 10.87530, 106.79940, 78),
  ('EB-128', 'dorm', 10.87530, 106.79940, 74),
  ('EB-129', 'campus', 10.87680, 106.80310, 80),
  ('EB-130', 'campus', 10.87680, 106.80310, 67),
  ('EB-131', 'campus', 10.87680, 106.80310, 75),
  ('EB-132', 'campus', 10.87680, 106.80310, 63),
  ('EB-133', 'services', 10.87820, 106.79580, 87),
  ('EB-134', 'services', 10.87820, 106.79580, 65)
ON CONFLICT (id) DO NOTHING;

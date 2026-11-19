import pg from "pg";

const { Pool } = pg;

export const pool = new Pool({
  host: process.env.PGHOST || "database",
  port: Number(process.env.PGPORT || 5432),
  database: process.env.PGDATABASE || "hubly",
  user: process.env.PGUSER || "hubly",
  password: process.env.PGPASSWORD,
  max: 10,
  idleTimeoutMillis: 30_000,
});

pool.on("error", (error) => {
  process.stderr.write(`PostgreSQL pool error: ${error.message}\n`);
});

import { access, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { pool } from "./pool.js";

const candidateSchemaPaths = [
  fileURLToPath(new URL("../../../database/init/schema.sql", import.meta.url)),
  "/app/database/init/schema.sql",
];

async function resolveSchemaPath() {
  for (const candidate of candidateSchemaPaths) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // try next path
    }
  }
  return null;
}

export async function runMigrations() {
  const schemaPath = await resolveSchemaPath();
  if (!schemaPath) return;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const sql = await readFile(schemaPath, "utf8");
    await client.query(sql);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

import { z } from "zod";
import { pool } from "../db/pool.js";

const positionSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});

export async function saveCurrentLocation(req, res, next) {
  const parsed = positionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Tọa độ không hợp lệ." });

  try {
    await pool.query(
      `INSERT INTO user_locations (user_id, latitude, longitude, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (user_id)
       DO UPDATE SET latitude = EXCLUDED.latitude,
         longitude = EXCLUDED.longitude, updated_at = now()`,
      [req.user.id, parsed.data.latitude, parsed.data.longitude],
    );
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}

export async function deleteCurrentLocation(req, res, next) {
  try {
    await pool.query("DELETE FROM user_locations WHERE user_id = $1", [req.user.id]);
    res.status(204).end();
  } catch (error) {
    next(error);
  }
}

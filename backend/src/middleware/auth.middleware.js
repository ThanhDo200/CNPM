import { pool } from "../db/pool.js";

export async function requireAuth(req, res, next) {
  const userId = req.session?.userId;
  if (!userId) return res.status(401).json({ error: "Bạn cần đăng nhập." });

  try {
    const result = await pool.query(
      "SELECT id, email, display_name, role FROM users WHERE id = $1",
      [userId],
    );
    if (!result.rowCount) {
      req.session.destroy(() => {});
      return res.status(401).json({ error: "Phiên đăng nhập không còn hợp lệ." });
    }
    req.user = result.rows[0];
    next();
  } catch (error) {
    next(error);
  }
}

export function requireOperator(req, res, next) {
  if (req.user?.role !== "operator") {
    return res.status(403).json({ error: "Tài khoản không có quyền vận hành." });
  }
  next();
}

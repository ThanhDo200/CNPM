import bcrypt from "bcryptjs";
import { z } from "zod";
import { pool } from "../db/pool.js";

const emailSchema = z.string().trim().email().max(254);
const passwordSchema = z.string().min(10).max(72);
const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  displayName: z.string().trim().min(2).max(80),
});
const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(72),
});

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
  };
}

function saveSession(req, userId) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error) => {
      if (error) return reject(error);
      req.session.userId = userId;
      req.session.save((saveError) => saveError ? reject(saveError) : resolve());
    });
  });
}

export async function register(req, res, next) {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Thông tin đăng ký không hợp lệ." });
  }

  try {
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const result = await pool.query(
      `INSERT INTO users (email, password_hash, display_name)
       VALUES ($1, $2, $3)
       RETURNING id, email, display_name, role`,
      [parsed.data.email, passwordHash, parsed.data.displayName],
    );
    await saveSession(req, result.rows[0].id);
    res.status(201).json({ user: publicUser(result.rows[0]) });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({ error: "Email này đã được đăng ký." });
    }
    next(error);
  }
}

export async function login(req, res, next) {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Email hoặc mật khẩu không hợp lệ." });
  }

  try {
    const result = await pool.query(
      "SELECT id, email, display_name, role, password_hash FROM users WHERE email = $1",
      [parsed.data.email],
    );
    const user = result.rows[0];
    const matches = user && await bcrypt.compare(parsed.data.password, user.password_hash);
    if (!matches) return res.status(401).json({ error: "Email hoặc mật khẩu không đúng." });

    await saveSession(req, user.id);
    res.json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
}

export function me(req, res) {
  const user = req.user;
  res.json({
    user: user ? {
      id: user.id,
      email: user.email,
      displayName: user.display_name ?? user.displayName,
      role: user.role,
    } : null,
  });
}

export function logout(req, res, next) {
  req.session.destroy((error) => {
    if (error) return next(error);
    res.clearCookie("hubly.sid", { httpOnly: true, sameSite: "lax", path: "/" });
    res.status(204).end();
  });
}

export async function createBootstrapOperator() {
  const { BOOTSTRAP_OPERATOR_EMAIL: email, BOOTSTRAP_OPERATOR_PASSWORD: password } = process.env;
  if (!email && !password) return;
  const parsedEmail = emailSchema.safeParse(email);
  if (!parsedEmail.success || !password || password.length < 8 || password.length > 72) {
    throw new Error("Bootstrap operator requires an email and an 8-72 character password.");
  }

  const passwordHash = await bcrypt.hash(password, 12);
  await pool.query(
    `INSERT INTO users (email, password_hash, display_name, role)
     VALUES ($1, $2, 'Hubly Operator', 'operator')
     ON CONFLICT (email) DO UPDATE
       SET password_hash = EXCLUDED.password_hash,
           role = 'operator'`,
    [parsedEmail.data, passwordHash],
  );
}

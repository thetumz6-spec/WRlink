import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { getPool } from '../db/pool.js';
import { getConfig } from '../config/env.js';

const config = getConfig();

const WRITE_ROLES = new Set(['admin', 'qc_manager', 'operator']);

/** ตรวจ Bearer token จาก header → user หรือ null */
export async function verifySession(authorizationHeader) {
  if (typeof authorizationHeader !== 'string') return null;
  const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token) return null;
  const pool = getPool();
  const rows = await pool.query(
    `SELECT u.id, u.username, u.display_name, u.role FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > NOW() AND u.is_active = 1`, [token]);
  return rows[0] || null;
}

export async function createSession(userId) {
  const pool = getPool();
  const token = crypto.randomBytes(32).toString('hex');
  const ttlHours = config.sessionTtlHours;
  // ล้าง session ที่หมดอายุของผู้ใช้นี้ไม่ให้ตารางโตไม่จำกัด
  await pool.query('DELETE FROM sessions WHERE user_id = ? AND expires_at <= NOW()', [userId]);
  await pool.query('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR))',
    [token, userId, ttlHours]);
  return { token, ttlHours };
}

export async function destroySession(token) {
  if (!token) return;
  await getPool().query('DELETE FROM sessions WHERE token = ?', [token]);
}

export async function verifyLogin(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') return null;
  const normalizedUser = username.trim();
  if (!normalizedUser || !password) return null;
  const pool = getPool();
  const rows = await pool.query('SELECT * FROM users WHERE username = ? AND is_active = 1', [normalizedUser]);
  const user = rows[0];
  if (!user) return null;
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) return null;
  return { id: user.id, username: user.username, display_name: user.display_name, role: user.role };
}

/** ตรวจว่า user มีสิทธิ์ตาม role หรือไม่ (viewer อ่านอย่างเดียว) */
export function canWrite(user) {
  return Boolean(user && WRITE_ROLES.has(user.role));
}
export function isAdmin(user) {
  return Boolean(user && user.role === 'admin');
}

import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { getPool } from '../db/pool.js';
import { getConfig } from '../config/env.js';
import { getHospitalInfo } from './hospital.service.js';

const config = getConfig();
const SAFE_DB_RE = /^[a-zA-Z0-9_]+$/;
const WRITE_ROLES = new Set(['admin', 'qc_manager', 'operator']);
const PBKDF2_ITERATIONS = 210000;

export function getLabDbName() {
  const raw = String(getConfig().labdb?.database || 'labdb').trim();
  return SAFE_DB_RE.test(raw) ? raw : 'labdb';
}

export function mapLabGroupToRole(userGroup) {
  const g = String(userGroup || '').trim().toLowerCase();
  if (g === 'admin') return 'admin';
  if (g === 'user') return 'operator';
  return 'viewer';
}

export function mapRoleToLabGroup(role) {
  const r = String(role || '').trim().toLowerCase();
  if (r === 'admin') return 'Admin';
  if (r === 'viewer') return 'Other';
  return 'User';
}

/** สร้าง hash รูปแบบเดียวกับ labdb.users: pbkdf2-sha256$210000$<salt_b64>$<hash_b64> */
export function hashLabPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(String(password), salt, PBKDF2_ITERATIONS, 32, 'sha256');
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

/** ตรวจรหัสผ่านรองรับทั้ง pbkdf2-sha256 (labdb.users) และ bcrypt */
export async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string' || !storedHash) return false;

  if (storedHash.startsWith('pbkdf2-sha256$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 4) return false;
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < 1000) return false;
    const saltB64 = parts[2];
    const expected = Buffer.from(parts[3], 'base64');
    if (!expected.length) return false;

    // 1) รูปแบบมาตรฐาน: salt เป็น raw bytes ที่ถอดจาก base64
    const saltBytes = Buffer.from(saltB64, 'base64');
    if (saltBytes.length) {
      const derived = crypto.pbkdf2Sync(password, saltBytes, iterations, expected.length, 'sha256');
      if (derived.length === expected.length && crypto.timingSafeEqual(derived, expected)) return true;
    }

    // 2) fallback เผื่อกรณีระบบต้นทางส่ง base64 string เป็น salt โดยตรง
    const derivedStr = crypto.pbkdf2Sync(password, saltB64, iterations, expected.length, 'sha256');
    return derivedStr.length === expected.length && crypto.timingSafeEqual(derivedStr, expected);
  }

  if (storedHash.startsWith('$2a$') || storedHash.startsWith('$2b$') || storedHash.startsWith('$2y$')) {
    return bcrypt.compare(password, storedHash);
  }

  return false;
}

/** ซิงค์ผู้ใช้จาก labdb.users เข้า bloodgas_qc.users เพื่อรองรับ FK ของตาราง sessions และ reviewed_by */
async function ensureLocalShadowUser(labUser) {
  const pool = getPool();
  const role = mapLabGroupToRole(labUser.user_group);
  const username = String(labUser.user_code).trim();
  const displayName = String(labUser.full_name || username).trim();
  const passwordHash = String(labUser.password_hash || '');
  const isActive = labUser.is_active ? 1 : 0;

  await pool.query(
    `INSERT INTO users (username, password_hash, display_name, role, is_active)
     VALUES (?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       password_hash = VALUES(password_hash),
       display_name = VALUES(display_name),
       role = VALUES(role),
       is_active = VALUES(is_active)`,
    [username, passwordHash, displayName, role, isActive]
  );

  const rows = await pool.query('SELECT id FROM users WHERE username = ?', [username]);
  return Number(rows[0]?.id);
}

/** ตรวจ Bearer token จาก header → user จาก labdb.users หรือ null */
export async function verifySession(authorizationHeader) {
  if (typeof authorizationHeader !== 'string') return null;
  const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  if (!token) return null;

  const db = getLabDbName();
  const pool = getPool();
  const rows = await pool.query(
    `SELECT u.id, lu.user_code, lu.full_name, lu.position_name, lu.user_group
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     JOIN ${db}.users lu ON lu.user_code = u.username
     WHERE s.token = ? AND s.expires_at > NOW() AND lu.is_active = 1`,
    [token]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    id: Number(row.id),
    username: row.user_code,
    display_name: row.full_name || row.user_code,
    position_name: row.position_name || '',
    user_group: row.user_group || 'User',
    role: mapLabGroupToRole(row.user_group)
  };
}

export async function createSession(userId) {
  const pool = getPool();
  const token = crypto.randomBytes(32).toString('hex');
  const ttlHours = config.sessionTtlHours;
  await pool.query('DELETE FROM sessions WHERE user_id = ? AND expires_at <= NOW()', [userId]);
  await pool.query('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? HOUR))',
    [token, userId, ttlHours]);
  return { token, ttlHours };
}

export async function destroySession(token) {
  if (!token) return;
  await getPool().query('DELETE FROM sessions WHERE token = ?', [token]);
}

let defaultAdminEnsured = false;

/** สร้างบัญชี admin หลัก (user_code = 'admin', รหัสผ่านเริ่มต้น = hcode จาก hi.setup) หากยังไม่มีใน labdb.users */
export async function ensureDefaultAdminUser() {
  if (defaultAdminEnsured) return;
  const db = getLabDbName();
  const pool = getPool();
  const existing = await pool.query(`SELECT user_code FROM ${db}.users WHERE user_code = 'admin' LIMIT 1`);
  if (existing.length) {
    defaultAdminEnsured = true;
    return;
  }
  const hosp = await getHospitalInfo().catch(() => null);
  const defaultPassword = String(hosp?.hospitalCode || process.env.DEFAULT_ADMIN_PASSWORD || 'admin').trim();
  const hash = hashLabPassword(defaultPassword);
  await pool.query(
    `INSERT IGNORE INTO ${db}.users (user_code, full_name, position_name, user_group, password_hash, is_active)
     VALUES ('admin', 'System Administrator', 'ผู้ดูแลระบบหลัก', 'Admin', ?, 1)`,
    [hash]
  );
  defaultAdminEnsured = true;
}

/** ตรวจสอบชื่อผู้ใช้และรหัสผ่านจากตาราง labdb.users (user_code + password_hash) */
export async function verifyLogin(username, password) {
  if (typeof username !== 'string' || typeof password !== 'string') return null;
  const normalizedUser = username.trim();
  if (!normalizedUser || !password) return null;

  if (normalizedUser.toLowerCase() === 'admin') {
    await ensureDefaultAdminUser().catch(() => {});
  }

  const db = getLabDbName();
  const pool = getPool();
  const rows = await pool.query(
    `SELECT user_code, full_name, position_name, user_group, password_hash, is_active
     FROM ${db}.users
     WHERE user_code = ? AND is_active = 1`,
    [normalizedUser]
  );
  const labUser = rows[0];
  if (!labUser || !labUser.password_hash) return null;

  const ok = await verifyPassword(password, labUser.password_hash);
  if (!ok) return null;

  const localUserId = await ensureLocalShadowUser(labUser);
  return {
    id: localUserId,
    username: labUser.user_code,
    display_name: labUser.full_name || labUser.user_code,
    position_name: labUser.position_name || '',
    user_group: labUser.user_group || 'User',
    role: mapLabGroupToRole(labUser.user_group)
  };
}

/** ตรวจว่า user มีสิทธิ์ตาม role หรือไม่ (viewer อ่านอย่างเดียว) */
export function canWrite(user) {
  return Boolean(user && WRITE_ROLES.has(user.role));
}
export function isAdmin(user) {
  return Boolean(user && user.role === 'admin');
}

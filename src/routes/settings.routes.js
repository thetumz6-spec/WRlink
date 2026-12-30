// ตั้งค่าระบบ: เครื่องมือ, analytes (TEa/Westgard/หน่วย), น้ำยาควบคุม + lot + ค่าเป้าหมาย,
// ผู้ใช้, แหล่งข้อมูล (HI/labresult), ค่าทั่วไป
import bcrypt from 'bcryptjs';
import { getPool, getLabdbPool, createExternalPool } from '../db/pool.js';
import { canWrite, isAdmin, getLabDbName, hashLabPassword, mapLabGroupToRole, mapRoleToLabGroup } from '../services/auth.service.js';
import { syncSource, isValidSqlIdentifier } from '../services/ingest.service.js';
import { getTeaDefault, WESTGARD_DEFAULT } from '../services/clia2024.js';
import { getConfig } from '../config/env.js';
import { labdbOptions, normalizeAnalyteCode, parseLevelNumber } from '../services/labdb.service.js';
import { clearHospitalInfoCache, getHospitalInfo } from '../services/hospital.service.js';

const ok = (data, meta) => ({ status: 'success', data, ...(meta ? { meta } : {}) });
const bad = (reply, code, message) => reply.code(code).send({ status: 'error', message });
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const VALID_ROLES = new Set(['admin', 'qc_manager', 'operator', 'viewer']);
const VALID_LOT_STATUS = new Set(['active', 'expired', 'retired']);
const VALID_TEA_MODES = new Set(['clia2024', 'ricos2020', 'custom', 'none']);
const VALID_TEA_UNITS = new Set(['abs', 'pct']);

function parseId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}
function handleDbError(request, reply, error, dupMessage) {
  if (error?.code === 'ER_DUP_ENTRY') return bad(reply, 409, dupMessage);
  if (error?.code === 'ER_NO_REFERENCED_ROW_2') return bad(reply, 400, 'ไม่พบข้อมูลอ้างอิงที่เลือก');
  request.log.error(error);
  return bad(reply, 500, 'เกิดข้อผิดพลาดในการบันทึกข้อมูล');
}
function validateMapping(mapping) {
  if (mapping === undefined) return true;
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) return false;
  return Object.values(mapping).every(isValidSqlIdentifier);
}

function requireWrite(request, reply) {
  if (!isAdmin(request.user)) { bad(reply, 403, 'เฉพาะผู้ดูแลระบบ (Admin) เท่านั้นในการตั้งค่าระบบ'); return false; }
  return true;
}
function requireAdmin(request, reply) {
  if (!isAdmin(request.user)) { bad(reply, 403, 'เฉพาะผู้ดูแลระบบเท่านั้น'); return false; }
  return true;
}

export async function settingsRoutes(fastify) {
  const pool = () => getPool();
  const liveLabdb = getConfig().qcDataSource === 'labdb';

  // ---------- options สำหรับ dropdown ----------
  fastify.get('/api/settings/options', async () => {
    if (liveLabdb) return ok(await labdbOptions());
    const instruments = await pool().query('SELECT id, code, name, device_type, facility, is_active FROM instruments ORDER BY code');
    const lots = await pool().query('SELECT id, lot_number, qc_name, expiry_date, status FROM qc_lots ORDER BY lot_number');
    const tests = await pool().query('SELECT id, code, display_name, uom FROM analytes WHERE is_active = 1 ORDER BY sort_order');
    const materials = await pool().query('SELECT id, name, manufacturer, is_active FROM control_materials ORDER BY name');
    const facilities = [...new Set(instruments.map((i) => i.facility).filter(Boolean))];
    return ok({ instruments, lots, tests, materials, facilities, levels: [1, 2, 3], statuses: ['Pass', 'Review', 'Out'] });
  });

  // ---------- เครื่องมือ ----------
  fastify.post('/api/settings/instruments', async (request, reply) => {
    if (!requireWrite(request, reply)) return;
    const { code, name, device_type, facility } = request.body || {};
    if (!code) return bad(reply, 400, 'ต้องระบุรหัสเครื่อง (code)');
    try {
      await pool().query('INSERT INTO instruments (code, name, device_type, facility) VALUES (?, ?, ?, ?)',
        [String(code).trim(), name || String(code).trim(), device_type || '', facility || null]);
      return ok({ code: String(code).trim() });
    } catch (error) {
      return handleDbError(request, reply, error, 'รหัสเครื่องนี้มีอยู่แล้ว');
    }
  });

  fastify.put('/api/settings/instruments/:id', async (request, reply) => {
    if (!requireWrite(request, reply)) return;
    const id = parseId(request.params.id);
    if (!id) return bad(reply, 400, 'รหัสเครื่องไม่ถูกต้อง');
    const { name, device_type, facility, is_active } = request.body || {};
    const res = await pool().query('UPDATE instruments SET name = COALESCE(?, name), device_type = COALESCE(?, device_type), facility = COALESCE(?, facility), is_active = COALESCE(?, is_active) WHERE id = ?',
      [name ?? null, device_type ?? null, facility ?? null, is_active ?? null, id]);
    if (!res.affectedRows) return bad(reply, 404, 'ไม่พบเครื่องที่ระบุ');
    return ok({ id });
  });

  // ---------- analytes + เกณฑ์ (TEa / Westgard / หน่วย) ----------
  fastify.get('/api/settings/analytes', async () => {
    const rows = await pool().query(
      `SELECT a.id, a.code, a.display_name, a.uom, a.decimals, a.source_code, a.sort_order, a.is_active,
              s.tea_mode, s.tea_value, s.tea_unit, s.tea_note, s.westgard
       FROM analytes a
       LEFT JOIN analyte_settings s ON s.analyte_id = a.id
       ORDER BY a.sort_order, a.id`);
    return ok(rows.map((r) => ({ ...r, westgard: safeParse(r.westgard, WESTGARD_DEFAULT) })));
  });

  fastify.put('/api/settings/analytes/:id', async (request, reply) => {
    if (!requireWrite(request, reply)) return;
    const id = parseId(request.params.id);
    if (!id) return bad(reply, 400, 'รหัส test ไม่ถูกต้อง');
    const b = request.body || {};
    if (b.tea_mode !== undefined && !VALID_TEA_MODES.has(b.tea_mode)) return bad(reply, 400, 'ค่า tea_mode ไม่ถูกต้อง');
    if (b.tea_unit !== undefined && !VALID_TEA_UNITS.has(b.tea_unit)) return bad(reply, 400, 'ค่า tea_unit ไม่ถูกต้อง');
    try {
      const res = await pool().query(
        `UPDATE analytes SET code = COALESCE(?, code), display_name = COALESCE(?, display_name), uom = COALESCE(?, uom),
                decimals = COALESCE(?, decimals), source_code = COALESCE(?, source_code), is_active = COALESCE(?, is_active)
         WHERE id = ?`,
        [b.code ?? null, b.display_name ?? null, b.uom ?? null, b.decimals ?? null, b.source_code ?? null, b.is_active ?? null, id]);
      if (!res.affectedRows) return bad(reply, 404, 'ไม่พบ test ที่ระบุ');
      if (b.tea_mode !== undefined || b.tea_value !== undefined || b.westgard !== undefined) {
        await pool().query(
          `INSERT INTO analyte_settings (analyte_id, tea_mode, tea_value, tea_unit, tea_note, westgard)
           VALUES (?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE tea_mode = VALUES(tea_mode), tea_value = VALUES(tea_value),
             tea_unit = VALUES(tea_unit), tea_note = VALUES(tea_note), westgard = VALUES(westgard)`,
          [id, b.tea_mode ?? 'custom', b.tea_value === '' ? null : (b.tea_value ?? null), b.tea_unit ?? 'abs', b.tea_note ?? null,
           JSON.stringify(b.westgard ?? WESTGARD_DEFAULT)]);
      }
      return ok({ id });
    } catch (error) {
      return handleDbError(request, reply, error, 'มี test รหัสนี้อยู่แล้ว');
    }
  });

  fastify.post('/api/settings/analytes', async (request, reply) => {
    if (!requireWrite(request, reply)) return;
    const b = request.body || {};
    const code = typeof b.code === 'string' ? b.code.trim() : '';
    if (!code) return bad(reply, 400, 'ต้องระบุรหัส test (code)');
    const tea = getTeaDefault(code);
    try {
      const res = await pool().query(
        'INSERT INTO analytes (code, display_name, uom, decimals, source_code, sort_order) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 10 FROM (SELECT MAX(sort_order) AS sort_order FROM analytes) t))',
        [code, b.display_name || code, b.uom || '', b.decimals ?? 2, b.source_code ?? null]);
      const analyteId = Number(res.insertId);
      await pool().query(
        `INSERT INTO analyte_settings (analyte_id, tea_mode, tea_value, tea_unit, tea_note, westgard)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [analyteId, tea.mode, tea.value, tea.unit, tea.note, JSON.stringify(b.westgard ?? WESTGARD_DEFAULT)]);
      return ok({ id: analyteId, teaDefault: tea });
    } catch (error) {
      return handleDbError(request, reply, error, 'มี test รหัสนี้อยู่แล้ว');
    }
  });

  // ---------- น้ำยาควบคุม ----------
  fastify.get('/api/settings/materials', async () => {
    const rows = await pool().query(
      `SELECT m.*, COUNT(l.id) AS lot_count, MIN(CASE WHEN l.status = 'active' THEN l.expiry_date END) AS nearest_expiry
       FROM control_materials m LEFT JOIN qc_lots l ON l.control_material_id = m.id AND l.status = 'active'
       GROUP BY m.id ORDER BY m.name`);
    return ok(rows);
  });

  fastify.post('/api/settings/materials', async (request, reply) => {
    if (!requireWrite(request, reply)) return;
    const b = request.body || {};
    const name = typeof b.name === 'string' ? b.name.trim() : '';
    if (!name) return bad(reply, 400, 'ต้องระบุชื่อน้ำยาควบคุม');
    try {
      await pool().query('INSERT INTO control_materials (name, manufacturer, cat_no, matrix) VALUES (?, ?, ?, ?)',
        [name, b.manufacturer || null, b.cat_no || null, b.matrix || null]);
      return ok({ name });
    } catch (error) {
      return handleDbError(request, reply, error, 'มีชื่อน้ำยานี้อยู่แล้ว');
    }
  });

  fastify.put('/api/settings/materials/:id', async (request, reply) => {
    if (!requireWrite(request, reply)) return;
    const id = parseId(request.params.id);
    if (!id) return bad(reply, 400, 'รหัสน้ำยาควบคุมไม่ถูกต้อง');
    const b = request.body || {};
    try {
      const res = await pool().query('UPDATE control_materials SET name = COALESCE(?, name), manufacturer = COALESCE(?, manufacturer), cat_no = COALESCE(?, cat_no), matrix = COALESCE(?, matrix), is_active = COALESCE(?, is_active) WHERE id = ?',
        [b.name ?? null, b.manufacturer ?? null, b.cat_no ?? null, b.matrix ?? null, b.is_active ?? null, id]);
      if (!res.affectedRows) return bad(reply, 404, 'ไม่พบน้ำยาควบคุมที่ระบุ');
      return ok({ id });
    } catch (error) {
      return handleDbError(request, reply, error, 'มีชื่อน้ำยานี้อยู่แล้ว');
    }
  });

  // ---------- lot + ค่าเป้าหมาย ----------
  fastify.get('/api/settings/lots', async (request) => {
    const materialId = request.query.material_id;
    const rows = await pool().query(
      `SELECT l.*, m.name AS material_name,
              (SELECT COUNT(*) FROM qc_lot_targets t WHERE t.qc_lot_id = l.id) AS target_count
       FROM qc_lots l JOIN control_materials m ON m.id = l.control_material_id
       ${materialId && materialId !== 'All' ? 'WHERE l.control_material_id = ?' : ''}
       ORDER BY l.lot_number`,
      materialId && materialId !== 'All' ? [materialId] : []);
    const today = new Date().toISOString().slice(0, 10);
    return ok(rows.map((row) => {
      const daysToExpiry = row.expiry_date ? Math.ceil((new Date(row.expiry_date) - new Date(today)) / 86400000) : null;
      const computedStatus = row.status === 'retired' ? 'retired' : (daysToExpiry !== null && daysToExpiry < 0 ? 'expired' : row.status);
      return { ...row, days_to_expiry: daysToExpiry, computed_status: computedStatus };
    }));
  });

  fastify.post('/api/settings/lots', async (request, reply) => {
    if (!requireWrite(request, reply)) return;
    const b = request.body || {};
    const lotNumber = typeof b.lot_number === 'string' ? b.lot_number.trim() : '';
    const materialId = parseId(b.control_material_id);
    const copyFromLotId = b.copy_from_lot_id ? parseId(b.copy_from_lot_id) : null;
    if (!lotNumber) return bad(reply, 400, 'ต้องระบุเลข lot');
    if (!materialId) return bad(reply, 400, 'ต้องเลือกน้ำยาควบคุม');
    if (b.status !== undefined && !VALID_LOT_STATUS.has(b.status)) return bad(reply, 400, 'สถานะ lot ไม่ถูกต้อง');
    if (b.expiry_date && !ISO_DATE_RE.test(String(b.expiry_date))) return bad(reply, 400, 'รูปแบบวันหมดอายุไม่ถูกต้อง');
    if (b.opened_date && !ISO_DATE_RE.test(String(b.opened_date))) return bad(reply, 400, 'รูปแบบวันที่เปิดใช้ไม่ถูกต้อง');
    try {
      const res = await pool().query('INSERT INTO qc_lots (control_material_id, lot_number, qc_name, expiry_date, opened_date, status) VALUES (?, ?, ?, ?, ?, ?)',
        [materialId, lotNumber, b.qc_name || `BG-${lotNumber}`, b.expiry_date || null, b.opened_date || null, b.status || 'active']);
      const newLotId = Number(res.insertId);
      let copied = 0;
      if (copyFromLotId && newLotId) {
        const copyRes = await pool().query(
          `INSERT IGNORE INTO qc_lot_targets (qc_lot_id, level, analyte_id, target_mean, target_sd, range_mode, low_limit, high_limit, source)
           SELECT ?, level, analyte_id, target_mean, target_sd, range_mode, low_limit, high_limit, 'quoted'
           FROM qc_lot_targets WHERE qc_lot_id = ?`,
          [newLotId, copyFromLotId]
        );
        copied = Number(copyRes.affectedRows || 0);
      }
      return ok({ id: newLotId, lot_number: lotNumber, copied });
    } catch (error) {
      return handleDbError(request, reply, error, 'มีเลข lot นี้อยู่แล้ว');
    }
  });

  fastify.put('/api/settings/lots/:id', async (request, reply) => {
    if (!requireWrite(request, reply)) return;
    const id = parseId(request.params.id);
    if (!id) return bad(reply, 400, 'รหัส lot ไม่ถูกต้อง');
    const b = request.body || {};
    if (b.status !== undefined && !VALID_LOT_STATUS.has(b.status)) return bad(reply, 400, 'สถานะ lot ไม่ถูกต้อง');
    if (b.expiry_date && !ISO_DATE_RE.test(String(b.expiry_date))) return bad(reply, 400, 'รูปแบบวันหมดอายุไม่ถูกต้อง');
    if (b.opened_date && !ISO_DATE_RE.test(String(b.opened_date))) return bad(reply, 400, 'รูปแบบวันที่เปิดใช้ไม่ถูกต้อง');
    const res = await pool().query('UPDATE qc_lots SET qc_name = COALESCE(?, qc_name), expiry_date = COALESCE(?, expiry_date), opened_date = COALESCE(?, opened_date), status = COALESCE(?, status) WHERE id = ?',
      [b.qc_name ?? null, b.expiry_date || null, b.opened_date || null, b.status ?? null, id]);
    if (!res.affectedRows) return bad(reply, 404, 'ไม่พบ lot ที่ระบุ');
    return ok({ id });
  });

  fastify.get('/api/settings/lots/:id/targets', async (request, reply) => {
    const lotId = parseId(request.params.id);
    if (!lotId) return bad(reply, 400, 'รหัส lot ไม่ถูกต้อง');
    const rows = await pool().query(
      `SELECT t.*, a.code, a.display_name, a.uom, a.decimals
       FROM qc_lot_targets t JOIN analytes a ON a.id = t.analyte_id
       WHERE t.qc_lot_id = ? ORDER BY a.sort_order`, [lotId]);
    return ok(rows);
  });

  fastify.get('/api/settings/lots/:id/calculated-targets', async (request, reply) => {
    const lotId = parseId(request.params.id);
    if (!lotId) return bad(reply, 400, 'รหัส lot ไม่ถูกต้อง');
    const [lot] = await pool().query('SELECT id, lot_number, qc_name FROM qc_lots WHERE id = ?', [lotId]);
    if (!lot) return bad(reply, 404, 'ไม่พบ lot ที่ระบุ');

    const analytes = await pool().query('SELECT id, code, display_name, uom, decimals FROM analytes WHERE is_active = 1 ORDER BY sort_order');
    const analyteByCode = new Map(analytes.map((a) => [a.code.toLowerCase(), a]));
    const roundDec = (v, d) => {
      if (v === null || v === undefined || !Number.isFinite(Number(v))) return null;
      const f = 10 ** d;
      return Math.round(Number(v) * f) / f;
    };

    if (liveLabdb) {
      const lotKeys = [...new Set([lot.lot_number, lot.qc_name].map((s) => String(s || '').trim()).filter(Boolean))];
      if (!lotKeys.length) return ok({ lot_id: lot.id, lot_number: lot.lot_number, source: 'labdb', items: [] });
      const ph = lotKeys.map(() => '?').join(',');
      const rows = await getLabdbPool().query(
        `SELECT test_name, control_level AS level, COUNT(*) AS n,
                AVG(result_value) AS calc_mean, STDDEV_SAMP(result_value) AS calc_sd
         FROM qc_report_ro.v_qc_result
         WHERE measurement_type IN ('M','C') AND result_value IS NOT NULL
           AND (lot_number IN (${ph}) OR control_lot IN (${ph}))
         GROUP BY test_name, control_level`,
        [...lotKeys, ...lotKeys]
      );
      const items = [];
      for (const r of rows) {
        const level = parseLevelNumber(r.level);
        const normCode = normalizeAnalyteCode(r.test_name);
        const analyte = analyteByCode.get(normCode.toLowerCase());
        if (!analyte || !Number.isInteger(level) || level < 1 || level > 3) continue;
        const dec = Number(analyte.decimals ?? 2);
        const n = Number(r.n || 0);
        items.push({
          level, analyte_id: analyte.id, code: analyte.code, n,
          mean: roundDec(r.calc_mean, dec),
          sd: roundDec(r.calc_sd, dec + 1),
          meets_clsi: n >= 20
        });
      }
      return ok({ lot_id: lot.id, lot_number: lot.lot_number, source: 'labdb', items });
    }

    const rows = await pool().query(
      `SELECT r.level, r.analyte_id, a.code, a.decimals, COUNT(*) AS n,
              AVG(r.result_value) AS calc_mean, STDDEV_SAMP(r.result_value) AS calc_sd
       FROM qc_results r
       JOIN analytes a ON a.id = r.analyte_id
       WHERE r.qc_lot_id = ? AND r.result_value IS NOT NULL AND r.eval_status <> 'rejected'
       GROUP BY r.level, r.analyte_id`,
      [lotId]
    );
    const items = rows
      .filter((r) => Number.isInteger(Number(r.level)) && Number(r.level) >= 1 && Number(r.level) <= 3)
      .map((r) => {
        const dec = Number(r.decimals ?? 2);
        const n = Number(r.n || 0);
        return {
          level: Number(r.level), analyte_id: Number(r.analyte_id), code: r.code, n,
          mean: roundDec(r.calc_mean, dec),
          sd: roundDec(r.calc_sd, dec + 1),
          meets_clsi: n >= 20
        };
      });
    return ok({ lot_id: lot.id, lot_number: lot.lot_number, source: 'database', items });
  });

  fastify.put('/api/settings/lots/:id/targets', async (request, reply) => {
    if (!requireWrite(request, reply)) return;
    const lotId = parseId(request.params.id);
    if (!lotId) return bad(reply, 400, 'รหัส lot ไม่ถูกต้อง');
    const targets = request.body?.targets;
    if (!Array.isArray(targets) || !targets.length) return bad(reply, 400, 'ต้องส่ง targets เป็น array');
    const VALID_SOURCE = new Set(['quoted', 'user']);
    let saved = 0;
    try {
      for (const t of targets) {
        const level = Number(t.level);
        const analyteId = parseId(t.analyte_id);
        if (!Number.isInteger(level) || level < 1 || level > 3 || !analyteId || t.target_mean === undefined || t.target_mean === null || t.target_mean === '') continue;
        const mean = Number(t.target_mean);
        const sd = t.target_sd === '' || t.target_sd === undefined || t.target_sd === null ? 0 : Number(t.target_sd);
        if (!Number.isFinite(mean) || !Number.isFinite(sd) || sd < 0) return bad(reply, 400, 'ค่า target_mean หรือ target_sd ไม่ถูกต้อง');
        const isManual = t.range_mode === 'manual';
        const lowLimit = t.low_limit !== undefined && t.low_limit !== null && t.low_limit !== '' && Number.isFinite(Number(t.low_limit)) ? Number(t.low_limit) : null;
        const highLimit = t.high_limit !== undefined && t.high_limit !== null && t.high_limit !== '' && Number.isFinite(Number(t.high_limit)) ? Number(t.high_limit) : null;
        const source = VALID_SOURCE.has(t.source) ? t.source : 'user';
        await pool().query(
          `INSERT INTO qc_lot_targets (qc_lot_id, level, analyte_id, target_mean, target_sd, range_mode, low_limit, high_limit, source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE target_mean = VALUES(target_mean), target_sd = VALUES(target_sd),
             range_mode = VALUES(range_mode), low_limit = VALUES(low_limit), high_limit = VALUES(high_limit), source = VALUES(source)`,
          [lotId, level, analyteId, mean, sd, isManual ? 'manual' : 'sd', lowLimit, highLimit, source]);
        saved++;
      }
      return ok({ lotId, saved });
    } catch (error) {
      return handleDbError(request, reply, error, 'ค่าเป้าหมายซ้ำ');
    }
  });

  // ---------- ผู้ใช้ (admin) — จัดการบน labdb.users ----------
  fastify.get('/api/settings/users', async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    const db = getLabDbName();
    const rows = await pool().query(
      `SELECT user_code, full_name, position_name, user_group, is_active, created_at
       FROM ${db}.users
       ORDER BY user_code ASC`
    );
    return ok(rows.map((u) => ({
      id: u.user_code,
      username: u.user_code,
      display_name: u.full_name || u.user_code,
      position_name: u.position_name || '',
      user_group: u.user_group || 'User',
      role: mapLabGroupToRole(u.user_group),
      is_active: u.is_active ? 1 : 0,
      created_at: u.created_at
    })));
  });

  fastify.post('/api/settings/users', async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    const b = request.body || {};
    const username = typeof b.username === 'string' ? b.username.trim() : '';
    const password = typeof b.password === 'string' ? b.password : '';
    const role = b.role || 'operator';
    if (!username || !password) return bad(reply, 400, 'ต้องระบุ username และ password');
    if (username.length > 20) return bad(reply, 400, 'รหัสผู้ใช้งาน (user_code) ต้องไม่เกิน 20 ตัวอักษร');
    if (password.length < 4) return bad(reply, 400, 'รหัสผ่านต้องมีอย่างน้อย 4 ตัวอักษร');
    if (!VALID_ROLES.has(role)) return bad(reply, 400, 'บทบาทผู้ใช้ไม่ถูกต้อง');
    try {
      const db = getLabDbName();
      const hash = hashLabPassword(password);
      const userGroup = mapRoleToLabGroup(role);
      const fullName = String(b.display_name || username).trim();
      const positionName = String(b.position_name || '').trim();
      const isActive = b.is_active === undefined ? 1 : (b.is_active ? 1 : 0);
      await pool().query(
        `INSERT INTO ${db}.users (user_code, full_name, position_name, user_group, password_hash, is_active)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [username, fullName, positionName, userGroup, hash, isActive]
      );
      return ok({ username });
    } catch (error) {
      return handleDbError(request, reply, error, 'มี username นี้อยู่แล้ว');
    }
  });

  fastify.put('/api/settings/users/:id', async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    const userCode = String(request.params?.id || '').trim();
    if (!userCode) return bad(reply, 400, 'รหัสผู้ใช้ไม่ถูกต้อง');
    const b = request.body || {};
    if (b.role !== undefined && !VALID_ROLES.has(b.role)) return bad(reply, 400, 'บทบาทผู้ใช้ไม่ถูกต้อง');
    const updates = [];
    const params = [];
    if (b.display_name !== undefined) { updates.push('full_name = ?'); params.push(String(b.display_name || '').trim()); }
    if (b.position_name !== undefined) { updates.push('position_name = ?'); params.push(String(b.position_name || '').trim()); }
    if (b.role !== undefined) { updates.push('user_group = ?'); params.push(mapRoleToLabGroup(b.role)); }
    if (b.is_active !== undefined) { updates.push('is_active = ?'); params.push(b.is_active ? 1 : 0); }
    if (b.password) {
      if (typeof b.password !== 'string' || b.password.length < 4) return bad(reply, 400, 'รหัสผ่านต้องมีอย่างน้อย 4 ตัวอักษร');
      updates.push('password_hash = ?'); params.push(hashLabPassword(b.password));
    }
    if (!updates.length) return bad(reply, 400, 'ไม่มีข้อมูลที่ต้องแก้ไข');
    params.push(userCode);
    const db = getLabDbName();
    const res = await pool().query(`UPDATE ${db}.users SET ${updates.join(', ')} WHERE user_code = ?`, params);
    if (!res.affectedRows) return bad(reply, 404, 'ไม่พบผู้ใช้ที่ระบุ');
    return ok({ id: userCode });
  });

  // ---------- แหล่งข้อมูล (admin) ----------
  fastify.get('/api/settings/sources', async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    if (liveLabdb) {
      const { host, port, database, user } = getConfig().labdb;
      return ok([{
        id: 'labdb-live',
        name: 'Live labdb (read-only)',
        db_host: host,
        db_port: port,
        db_name: database,
        db_user: user,
        table_name: 'qc_report_ro.v_qc_result',
        column_mapping: { mode: 'read-only view', transmission_view: 'qc_report_ro.v_qc_transmission', result_view: 'qc_report_ro.v_qc_result' },
        is_active: 1,
        last_sync_at: null,
        read_only: true,
        source_mode: 'labdb'
      }]);
    }
    const rows = await pool().query('SELECT id, name, db_host, db_port, db_name, db_user, table_name, column_mapping, is_active, last_sync_at FROM ingest_sources ORDER BY id');
    return ok(rows.map((r) => ({ ...r, column_mapping: safeParse(r.column_mapping, {}) })));
  });

  fastify.post('/api/settings/sources', async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    const b = request.body || {};
    if (!b.name || !b.db_host || !b.db_name || !b.db_user) return bad(reply, 400, 'ต้องระบุ name, db_host, db_name, db_user');
    const tableName = b.table_name || 'lab_result';
    if (!isValidSqlIdentifier(tableName)) return bad(reply, 400, 'ชื่อตารางไม่ถูกต้อง (ใช้ได้เฉพาะ A-Z, 0-9, _)');
    if (!validateMapping(b.column_mapping)) return bad(reply, 400, 'ชื่อคอลัมน์ใน column_mapping ไม่ถูกต้อง');
    try {
      await pool().query(
        `INSERT INTO ingest_sources (name, db_host, db_port, db_name, db_user, db_password, table_name, column_mapping, is_active)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [b.name, b.db_host, Number(b.db_port || 3306), b.db_name, b.db_user, b.db_password || '', tableName,
         JSON.stringify(b.column_mapping || {}), b.is_active ?? 1]);
      return ok({ name: b.name });
    } catch (error) {
      return handleDbError(request, reply, error, 'มีชื่อแหล่งข้อมูลนี้อยู่แล้ว');
    }
  });

  fastify.put('/api/settings/sources/:id', async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    const id = parseId(request.params.id);
    if (!id) return bad(reply, 400, 'รหัสแหล่งข้อมูลไม่ถูกต้อง');
    const b = request.body || {};
    if (b.table_name !== undefined && !isValidSqlIdentifier(b.table_name)) return bad(reply, 400, 'ชื่อตารางไม่ถูกต้อง (ใช้ได้เฉพาะ A-Z, 0-9, _)');
    if (!validateMapping(b.column_mapping)) return bad(reply, 400, 'ชื่อคอลัมน์ใน column_mapping ไม่ถูกต้อง');
    const updates = [];
    const params = [];
    for (const [field, col] of [['name', 'name'], ['db_host', 'db_host'], ['db_port', 'db_port'], ['db_name', 'db_name'],
      ['db_user', 'db_user'], ['table_name', 'table_name'], ['is_active', 'is_active']]) {
      if (b[field] !== undefined) { updates.push(`${col} = ?`); params.push(b[field]); }
    }
    if (b.db_password) { updates.push('db_password = ?'); params.push(b.db_password); } // ว่าง = คงรหัสเดิม
    if (b.column_mapping !== undefined) { updates.push('column_mapping = ?'); params.push(JSON.stringify(b.column_mapping)); }
    if (!updates.length) return bad(reply, 400, 'ไม่มีข้อมูลที่ต้องแก้ไข');
    params.push(id);
    try {
      const res = await pool().query(`UPDATE ingest_sources SET ${updates.join(', ')} WHERE id = ?`, params);
      if (!res.affectedRows) return bad(reply, 404, 'ไม่พบแหล่งข้อมูล');
      return ok({ id });
    } catch (error) {
      return handleDbError(request, reply, error, 'มีชื่อแหล่งข้อมูลนี้อยู่แล้ว');
    }
  });

  fastify.post('/api/settings/sources/:id/test', async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    if (liveLabdb) return bad(reply, 400, 'โหมด labdb แบบอ่านอย่างเดียว ไม่รองรับการทดสอบ source ingest');
    const id = parseId(request.params.id);
    if (!id) return bad(reply, 400, 'รหัสแหล่งข้อมูลไม่ถูกต้อง');
    const rows = await pool().query('SELECT * FROM ingest_sources WHERE id = ?', [id]);
    const source = rows[0];
    if (!source) return bad(reply, 404, 'ไม่พบแหล่งข้อมูล');
    if (!isValidSqlIdentifier(source.table_name)) return bad(reply, 400, 'ชื่อตารางต้นทางไม่ถูกต้อง');
    const external = createExternalPool(source);
    try {
      const count = await external.query(`SELECT COUNT(*) AS total FROM \`${source.table_name}\``);
      return ok({ connected: true, table: source.table_name, total: count[0]?.total ?? 0 });
    } catch (error) {
      request.log.warn(error, 'External source connection test failed');
      return ok({ connected: false, error: error?.code || 'เชื่อมต่อฐานข้อมูลปลายทางไม่สำเร็จ' });
    } finally {
      await external.end();
    }
  });

  fastify.post('/api/settings/sources/:id/sync', async (request, reply) => {
    if (!requireWrite(request, reply)) return;
    if (liveLabdb) return bad(reply, 400, 'โหมด labdb แบบอ่านอย่างเดียว ไม่รองรับการ sync');
    const id = parseId(request.params.id);
    if (!id) return bad(reply, 400, 'รหัสแหล่งข้อมูลไม่ถูกต้อง');
    try {
      const result = await syncSource(id);
      return ok(result);
    } catch (error) {
      if (error?.statusCode >= 400 && error?.statusCode < 500) {
        return bad(reply, error.statusCode, error.message);
      }
      request.log.error(error);
      return bad(reply, 500, 'เกิดข้อผิดพลาดระหว่างซิงค์ข้อมูล');
    }
  });

  fastify.get('/api/settings/sources/:id/logs', async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    const id = parseId(request.params.id);
    if (!id) return bad(reply, 400, 'รหัสแหล่งข้อมูลไม่ถูกต้อง');
    const rows = await pool().query('SELECT * FROM ingest_logs WHERE source_id = ? ORDER BY id DESC LIMIT 20', [id]);
    return ok(rows);
  });

  // ---------- ทดสอบเชื่อมต่อ MinIO (รูปผู้ป่วย) ----------
  fastify.post('/api/settings/minio/test', async (request, reply) => {
    if (!requireAdmin(request, reply)) return;
    const b = request.body || {};
    const endpoint = String(b.endpoint || '').trim().replace(/\/+$/, '');
    const bucket = String(b.bucket || '').trim().replace(/^\/+|\/+$/g, '');
    const ext = String(b.ext || 'jpg').trim().replace(/^\.+/, '') || 'jpg';
    const sampleCid = String(b.sample_cid || '').trim();
    if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
      return bad(reply, 400, 'MinIO Endpoint ต้องขึ้นต้นด้วย http:// หรือ https://');
    }
    if (!bucket) return bad(reply, 400, 'กรุณาระบุชื่อ Bucket');

    const testUrl = sampleCid
      ? `${endpoint}/${encodeURIComponent(bucket)}/${encodeURIComponent(sampleCid)}.${encodeURIComponent(ext)}`
      : `${endpoint}/${encodeURIComponent(bucket)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(testUrl, { method: 'HEAD', signal: controller.signal });
      return ok({
        reachable: res.ok,
        status: res.status,
        contentType: res.headers.get('content-type') || '',
        url: testUrl
      });
    } catch (error) {
      return ok({
        reachable: false,
        status: 0,
        url: testUrl,
        error: error?.name === 'AbortError' ? 'หมดเวลาเชื่อมต่อ (timeout 5s)' : (error?.message || 'เชื่อมต่อ MinIO ไม่สำเร็จ')
      });
    } finally {
      clearTimeout(timer);
    }
  });

  // ---------- ค่าตั้งค่าทั่วไป ----------
  fastify.get('/api/settings/kv', async () => {
    const rows = await pool().query('SELECT skey, svalue FROM settings');
    const kv = Object.fromEntries(rows.map((r) => [r.skey, r.svalue]));
    const hosp = await getHospitalInfo();
    if (hosp?.source && hosp.source !== 'settings' && hosp.source !== 'default' && hosp.hospitalName) {
      kv.org_name = hosp.hospitalName;
      if (hosp.hospitalCode) kv.org_short = hosp.hospitalCode;
    }
    return ok(kv);
  });

  fastify.put('/api/settings/kv', async (request, reply) => {
    if (!requireWrite(request, reply)) return;
    const body = request.body || {};
    let items = null;
    if (body.items && typeof body.items === 'object' && !Array.isArray(body.items)) {
      items = body.items;
    } else if (typeof body.key === 'string' && body.key.trim()) {
      items = { [body.key.trim()]: body.value };
    }
    if (!items) return bad(reply, 400, 'ต้องระบุ items หรือ key');
    const savedKeys = [];
    for (const [key, value] of Object.entries(items)) {
      const cleanKey = String(key || '').trim();
      if (!cleanKey) continue;
      await pool().query('INSERT INTO settings (skey, svalue) VALUES (?, ?) ON DUPLICATE KEY UPDATE svalue = VALUES(svalue)',
        [cleanKey, String(value ?? '')]);
      savedKeys.push(cleanKey);
    }
    if (!savedKeys.length) return bad(reply, 400, 'ไม่มีคีย์ที่ต้องบันทึก');
    if (savedKeys.includes('org_name') || savedKeys.includes('org_short')) {
      clearHospitalInfoCache();
    }
    return ok(savedKeys);
  });
}

function safeParse(text, fallback) {
  try { return JSON.parse(text || '') ?? fallback; } catch { return fallback; }
}

// Lab Receive endpoints — จัดการรับและตรวจสอบผล Lab จาก labdb.held_results & labdb.held_result_items
// Workflow: อ่านผล -> แก้ไขผลได้ (บันทึก audit ลง held_result_edits) -> กด Report (อัปเดต released_by/released_at และ action_status='released') -> กด Approve (อัปเดต approved_by/approved_at และ action_status='approved')
import { getPool } from '../db/pool.js';
import { canWrite } from '../services/auth.service.js';
import { getConfig } from '../config/env.js';
import { syncHeldResultToHis, fetchHisPreviousResults, fetchHisPatientCid } from '../services/his-lab.service.js';

const ok = (data, meta) => ({ status: 'success', data, ...(meta ? { meta } : {}) });
const bad = (reply, code, message) => reply.code(code).send({ status: 'error', message });
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_DB_RE = /^[a-zA-Z0-9_]+$/;

function getLabDbName() {
  const raw = String(getConfig().labdb?.database || 'labdb').trim();
  return SAFE_DB_RE.test(raw) ? raw : 'labdb';
}

function positiveInt(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function actorNameOf(user) {
  return String(user?.display_name || user?.username || '').trim() || 'unknown';
}

let auditSchemaEnsured = false;

/** สร้างตาราง lab_activity_log และคอลัมน์ reason บน held_result_edits อัตโนมัติหากยังไม่มี */
async function ensureAuditSchema(conn, db) {
  if (auditSchemaEnsured) return;
  try {
    await conn.query(
      `CREATE TABLE IF NOT EXISTS ${db}.lab_activity_log (
        log_id BIGINT(20) NOT NULL AUTO_INCREMENT,
        held_id BIGINT(20) NOT NULL,
        lab_number VARCHAR(50) NOT NULL DEFAULT '',
        hn VARCHAR(20) NULL,
        action_type VARCHAR(30) NOT NULL,
        test_name VARCHAR(100) NULL,
        old_value VARCHAR(255) NULL,
        new_value VARCHAR(255) NULL,
        reason VARCHAR(500) NULL,
        detail VARCHAR(500) NULL,
        actor_code VARCHAR(50) NULL,
        actor_name VARCHAR(150) NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (log_id),
        KEY idx_lab_activity_held (held_id, created_at),
        KEY idx_lab_activity_ln (lab_number)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
    );

    const cols = await conn.query(`SHOW COLUMNS FROM ${db}.held_result_edits LIKE 'reason'`);
    if (!cols.length) {
      await conn.query(`ALTER TABLE ${db}.held_result_edits ADD COLUMN reason VARCHAR(500) NULL AFTER new_value`);
    }
    auditSchemaEnsured = true;
  } catch {
    // ปล่อยผ่านถ้าไม่มีสิทธิ์ DDL
  }
}

async function writeActivityLog(conn, db, {
  heldId, labNumber = '', hn = null, actionType,
  testName = null, oldValue = null, newValue = null,
  reason = null, detail = null, user = null
}) {
  try {
    await ensureAuditSchema(conn, db);
    await conn.query(
      `INSERT INTO ${db}.lab_activity_log
       (held_id, lab_number, hn, action_type, test_name, old_value, new_value, reason, detail, actor_code, actor_name, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        heldId,
        String(labNumber || '').slice(0, 50),
        hn ? String(hn).slice(0, 20) : null,
        String(actionType || '').slice(0, 30),
        testName ? String(testName).slice(0, 100) : null,
        oldValue !== null && oldValue !== undefined ? String(oldValue).slice(0, 255) : null,
        newValue !== null && newValue !== undefined ? String(newValue).slice(0, 255) : null,
        reason ? String(reason).trim().slice(0, 500) : null,
        detail ? String(detail).trim().slice(0, 500) : null,
        user?.username ? String(user.username).slice(0, 50) : null,
        actorNameOf(user)
      ]
    );
  } catch {}
}

function formatVisitRow(row) {
  const totalItems = Number(row.total_items || 0);
  const reportedItems = Number(row.reported_items || 0);
  const approvedItems = Number(row.approved_items || 0);
  const editedItems = Number(row.edited_items || 0);

  let workflowStatus = 'pending';
  if (row.status === 'rejected') {
    workflowStatus = 'rejected';
  } else if (row.status === 'approved' || (totalItems > 0 && approvedItems === totalItems)) {
    workflowStatus = 'approved';
  } else if (row.released_by || reportedItems > 0) {
    workflowStatus = 'reported';
  }

  return {
    held_id: Number(row.held_id),
    device_code: row.device_code || '',
    device_name: row.device_name || row.device_code || '',
    device_model: row.device_model || '',
    facility_location: row.facility_location || '',
    lab_number: row.lab_number || '',
    received_at: row.received_at || null,
    status: row.status || 'pending',
    workflow_status: workflowStatus,
    released_by: row.released_by || null,
    released_at: row.released_at || null,
    approved_by: row.approved_by || null,
    approved_at: row.approved_at || null,
    review_note: row.review_note || null,
    lab_comment: row.lab_comment || null,
    his_sent_at: row.his_sent_at || null,
    hn: row.hn || '',
    an: row.an || '',
    vn: row.vn || '',
    patient_name: row.patient_name || '',
    sex: row.sex || '',
    birthdate: row.birthdate || null,
    ward_name: row.ward_name || '',
    diag: row.diag || '',
    height_cm: row.height_cm ?? null,
    weight_kg: row.weight_kg ?? null,
    patient_type: row.patient_type || '',
    clinician: row.clinician || '',
    labcode: row.labcode || '',
    lab_name: row.lab_name || '',
    order_by: row.order_by || '',
    order_at: row.order_at || null,
    receive_by: row.receive_by || '',
    receive_at: row.receive_at || null,
    total_items: totalItems,
    reported_items: reportedItems,
    approved_items: approvedItems,
    edited_items: editedItems
  };
}

async function fetchVisitDetail(conn, db, heldId) {
  await ensureAuditSchema(conn, db);
  const visitRows = await conn.query(
    `SELECT h.held_id, h.device_code, dm.device_name, dm.device_model, dm.facility_location,
            h.lab_number, h.received_at, h.status,
            h.approved_by, h.approved_at, h.review_note, h.his_sent_at,
            h.hn, h.an, h.vn, h.patient_name, h.sex, h.birthdate, h.ward_name,
            h.diag, h.height_cm, h.weight_kg, h.patient_type, h.clinician,
            h.labcode, h.lab_name, h.order_by, h.order_at, h.receive_by, h.receive_at,
            h.lab_comment, h.released_by, h.released_at,
            COUNT(i.item_id) AS total_items,
            SUM(CASE WHEN i.action_status IN ('released', 'approved') THEN 1 ELSE 0 END) AS reported_items,
            SUM(CASE WHEN i.action_status = 'approved' THEN 1 ELSE 0 END) AS approved_items,
            SUM(CASE WHEN i.edit = 'Y' THEN 1 ELSE 0 END) AS edited_items
     FROM ${db}.held_results h
     LEFT JOIN ${db}.devices_master dm ON dm.device_code = h.device_code
     LEFT JOIN ${db}.held_result_items i ON i.held_id = h.held_id
     WHERE h.held_id = ?
     GROUP BY h.held_id`,
    [heldId]
  );
  if (!visitRows.length) return null;

  const items = await conn.query(
    `SELECT item_id, held_id, test_name, result_value, unit, ref_range, flag,
            previous_result, comment, edit, edited_by, edited_at, action_status
     FROM ${db}.held_result_items
     WHERE held_id = ?
     ORDER BY item_id ASC`,
    [heldId]
  );

  let edits = [];
  try {
    edits = await conn.query(
      `SELECT e.edit_id, e.item_id, i.test_name, e.old_value, e.new_value, e.reason, e.edited_by, e.edited_at
       FROM ${db}.held_result_edits e
       JOIN ${db}.held_result_items i ON i.item_id = e.item_id
       WHERE i.held_id = ?
       ORDER BY e.edited_at DESC, e.edit_id DESC
       LIMIT 100`,
      [heldId]
    );
  } catch {
    edits = await conn.query(
      `SELECT e.edit_id, e.item_id, i.test_name, e.old_value, e.new_value, NULL AS reason, e.edited_by, e.edited_at
       FROM ${db}.held_result_edits e
       JOIN ${db}.held_result_items i ON i.item_id = e.item_id
       WHERE i.held_id = ?
       ORDER BY e.edited_at DESC, e.edit_id DESC
       LIMIT 100`,
      [heldId]
    );
  }

  let activityLogs = [];
  try {
    activityLogs = await conn.query(
      `SELECT log_id, action_type, test_name, old_value, new_value, reason, detail, actor_code, actor_name, created_at
       FROM ${db}.lab_activity_log
       WHERE held_id = ?
       ORDER BY created_at DESC, log_id DESC
       LIMIT 150`,
      [heldId]
    );
  } catch {}

  const visit = formatVisitRow(visitRows[0]);

  // อ่านตั้งค่า MinIO (รูปผู้ป่วย) จากตาราง settings (fallback ไป env / ค่าเริ่มต้น)
  let minioEnabled = true;
  let minioBase = String(process.env.PT_IMAGE_BASE_URL || 'http://192.168.8.5:9000/ptimage').replace(/\/+$/, '');
  let minioExt = 'jpg';
  try {
    const kvRows = await conn.query(
      "SELECT skey, svalue FROM settings WHERE skey IN ('minio_enabled', 'minio_endpoint', 'minio_bucket', 'minio_ext')"
    );
    const kv = Object.fromEntries(kvRows.map((r) => [r.skey, r.svalue]));
    if (kv.minio_enabled === '0') minioEnabled = false;
    const ep = String(kv.minio_endpoint || '').trim().replace(/\/+$/, '');
    const bk = String(kv.minio_bucket || '').trim().replace(/^\/+|\/+$/g, '');
    if (ep && bk) minioBase = `${ep}/${bk}`;
    if (kv.minio_ext && String(kv.minio_ext).trim()) minioExt = String(kv.minio_ext).trim().replace(/^\.+/, '');
  } catch {}

  // ดึงเลขบัตรประชาชน (pop_id) จาก HIS เพื่อสร้าง URL รูปผู้ป่วยจาก MinIO
  if (minioEnabled && visit.hn) {
    try {
      const cid = await fetchHisPatientCid({ hn: visit.hn, labConn: conn });
      visit.cid = cid || null;
      visit.photo_url = cid ? `${minioBase}/${encodeURIComponent(cid)}.${encodeURIComponent(minioExt)}` : null;
    } catch {
      visit.cid = null;
      visit.photo_url = null;
    }
  } else {
    visit.cid = null;
    visit.photo_url = null;
  }

  // ดึงผลย้อนหลัง 3 ค่า (Pre1, Pre2, Pre3) ของ HN เดียวกันจาก held_results และ fallback ไป HIS
  const prevMap = new Map(); // lowerTestName -> Array<{ value, at, ln }>
  if (visit.hn) {
    const prevRows = await conn.query(
      `SELECT h.held_id, h.lab_number, h.received_at, i.test_name, i.result_value
       FROM ${db}.held_results h
       JOIN ${db}.held_result_items i ON i.held_id = h.held_id
       WHERE h.hn = ?
         AND h.held_id <> ?
         AND (h.received_at < ? OR (h.received_at = ? AND h.held_id < ?))
         AND i.result_value IS NOT NULL AND TRIM(i.result_value) <> ''
       ORDER BY h.received_at DESC, h.held_id DESC
       LIMIT 240`,
      [visit.hn, heldId, visit.received_at, visit.received_at, heldId]
    );
    for (const r of prevRows) {
      const key = String(r.test_name || '').trim().toLowerCase();
      if (!key) continue;
      if (!prevMap.has(key)) prevMap.set(key, []);
      const list = prevMap.get(key);
      if (list.length >= 3) continue;
      const rowLn = String(r.lab_number || '').trim();
      if (rowLn && list.some((x) => x.ln === rowLn)) continue;
      list.push({ value: String(r.result_value).trim(), at: r.received_at || null, ln: rowLn });
    }

    // ถ้ายังมี test ที่ได้ผลย้อนหลังไม่ครบ 3 ค่า ให้ดึงเสริมจาก HIS (hi.lbbk + hi.labresult)
    const needsHis = items.some((i) => (prevMap.get(String(i.test_name || '').trim().toLowerCase())?.length || 0) < 3);
    if (needsHis && visit.labcode) {
      try {
        const hisPrev = await fetchHisPreviousResults({
          hn: visit.hn,
          excludeLn: visit.lab_number,
          labcode: visit.labcode,
          labConn: conn
        });
        for (const [key, hisList] of hisPrev.entries()) {
          if (!prevMap.has(key)) prevMap.set(key, []);
          const list = prevMap.get(key);
          for (const entry of hisList) {
            if (list.length >= 3) break;
            if (entry.ln && list.some((x) => x.ln === entry.ln)) continue;
            list.push(entry);
          }
        }
      } catch {
        // ไม่ให้ error การดึงผลย้อนหลังจาก HIS มาขัดขวางการเปิดหน้าผลตรวจ
      }
    }
  }

  return {
    visit,
    items: items.map((i) => {
      const key = String(i.test_name || '').trim().toLowerCase();
      const hist = prevMap.get(key) || [];
      const pre1 = hist[0]?.value ?? (i.previous_result ? String(i.previous_result).trim() : '');
      const pre2 = hist[1]?.value ?? '';
      const pre3 = hist[2]?.value ?? '';
      return {
        item_id: Number(i.item_id),
        held_id: Number(i.held_id),
        test_name: i.test_name || '',
        result_value: i.result_value ?? '',
        unit: i.unit || '',
        ref_range: i.ref_range || '',
        flag: i.flag || '',
        previous_result: i.previous_result ?? '',
        pre1,
        pre1_at: hist[0]?.at || null,
        pre2,
        pre2_at: hist[1]?.at || null,
        pre3,
        pre3_at: hist[2]?.at || null,
        comment: i.comment ?? '',
        edit: i.edit || 'N',
        edited_by: i.edited_by || null,
        edited_at: i.edited_at || null,
        action_status: i.action_status || 'none'
      };
    }),
    edits: edits.map((e) => ({
      edit_id: Number(e.edit_id),
      item_id: Number(e.item_id),
      test_name: e.test_name || '',
      old_value: e.old_value ?? '',
      new_value: e.new_value ?? '',
      reason: e.reason || '',
      edited_by: e.edited_by || '',
      edited_at: e.edited_at || null
    })),
    activityLogs: activityLogs.map((l) => ({
      log_id: Number(l.log_id),
      action_type: l.action_type || '',
      test_name: l.test_name || '',
      old_value: l.old_value ?? '',
      new_value: l.new_value ?? '',
      reason: l.reason || '',
      detail: l.detail || '',
      actor_code: l.actor_code || '',
      actor_name: l.actor_name || '',
      created_at: l.created_at || null
    }))
  };
}

/** บันทึกรายการที่แก้ไข (ใช้ร่วมกันระหว่าง /save และ /report) — ห้ามแก้รายการที่ Approve แล้ว และบังคับระบุเหตุผลเมื่อแก้ค่าผลตรวจ */
async function applyItemEdits(conn, db, heldId, itemsPayload, user, editReason = '', visitMeta = {}) {
  if (!Array.isArray(itemsPayload) || !itemsPayload.length) return { updatedCount: 0, valueChangedCount: 0 };

  const actorName = actorNameOf(user);
  const cleanReason = String(editReason || '').trim();
  const existingRows = await conn.query(
    `SELECT item_id, test_name, result_value, flag, comment, action_status
     FROM ${db}.held_result_items
     WHERE held_id = ?`,
    [heldId]
  );
  const existingMap = new Map(existingRows.map((r) => [Number(r.item_id), r]));

  const pendingChanges = [];
  for (const patch of itemsPayload) {
    const itemId = positiveInt(patch?.item_id);
    if (!itemId) continue;
    const current = existingMap.get(itemId);
    if (!current) continue;

    const nextResult = patch.result_value !== undefined ? String(patch.result_value ?? '').trim() : String(current.result_value ?? '');
    const nextFlag = patch.flag !== undefined ? String(patch.flag ?? '').trim().slice(0, 20) : String(current.flag ?? '');
    const nextComment = patch.comment !== undefined ? (String(patch.comment ?? '').trim() || null) : (current.comment ?? null);

    const oldResult = String(current.result_value ?? '');
    const oldFlag = String(current.flag ?? '');
    const oldComment = current.comment ?? null;

    const valueChanged = nextResult !== oldResult;
    const anyChanged = valueChanged || nextFlag !== oldFlag || nextComment !== oldComment;
    if (!anyChanged) continue;

    if (current.action_status === 'approved') {
      const err = new Error(`รายการ "${current.test_name}" ถูก Approve แล้ว ห้ามแก้ไขผล (ต้องกด Unapprove พร้อมระบุเหตุผลก่อน)`);
      err.statusCode = 400;
      throw err;
    }

    pendingChanges.push({
      itemId,
      testName: current.test_name,
      oldResult,
      nextResult,
      oldFlag,
      nextFlag,
      nextComment,
      valueChanged
    });
  }

  const valueChangedCount = pendingChanges.filter((c) => c.valueChanged).length;
  if (valueChangedCount > 0 && cleanReason.length < 2) {
    const err = new Error('กรุณาระบุเหตุผลในการแก้ไขค่าผลตรวจ (อย่างน้อย 2 ตัวอักษร)');
    err.statusCode = 400;
    throw err;
  }

  for (const ch of pendingChanges) {
    if (ch.valueChanged) {
      await conn.query(
        `INSERT INTO ${db}.held_result_edits (item_id, old_value, new_value, reason, edited_by, edited_at)
         VALUES (?, ?, ?, ?, ?, NOW())`,
        [ch.itemId, ch.oldResult, ch.nextResult, cleanReason, actorName]
      );
      await writeActivityLog(conn, db, {
        heldId,
        labNumber: visitMeta.lab_number,
        hn: visitMeta.hn,
        actionType: 'EDIT',
        testName: ch.testName,
        oldValue: ch.oldResult,
        newValue: ch.nextResult,
        reason: cleanReason,
        detail: `แก้ไขค่า ${ch.testName}: ${ch.oldResult} → ${ch.nextResult}`,
        user
      });
    } else if (ch.nextFlag !== ch.oldFlag) {
      await writeActivityLog(conn, db, {
        heldId,
        labNumber: visitMeta.lab_number,
        hn: visitMeta.hn,
        actionType: 'EDIT_FLAG',
        testName: ch.testName,
        oldValue: ch.oldFlag,
        newValue: ch.nextFlag,
        reason: cleanReason || null,
        detail: `เปลี่ยน Flag ${ch.testName}: ${ch.oldFlag || '-'} → ${ch.nextFlag || '-'}`,
        user
      });
    }

    await conn.query(
      `UPDATE ${db}.held_result_items
       SET result_value = ?, flag = ?, comment = ?, edit = 'Y', edited_by = ?, edited_at = NOW()
       WHERE item_id = ? AND held_id = ?`,
      [ch.nextResult, ch.nextFlag, ch.nextComment, actorName, ch.itemId, heldId]
    );
  }

  return { updatedCount: pendingChanges.length, valueChangedCount };
}

export async function labReceiveRoutes(app) {
  // 1) Lookup visit list จาก held_results
  app.get('/api/lab-receive/visits', async (request, reply) => {
    const db = getLabDbName();
    const { from, to, status, searchField, search } = request.query || {};

    for (const [k, v] of [['from', from], ['to', to]]) {
      if (v && !ISO_DATE_RE.test(String(v))) {
        return bad(reply, 400, `รูปแบบวันที่ ${k} ไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)`);
      }
    }

    const where = [];
    const params = [];

    if (from) { where.push('DATE(h.received_at) >= ?'); params.push(String(from)); }
    if (to) { where.push('DATE(h.received_at) <= ?'); params.push(String(to)); }

    if (status && status !== 'All') {
      if (status === 'pending') {
        where.push("h.status = 'pending' AND (h.released_by IS NULL OR h.released_by = '')");
      } else if (status === 'reported') {
        where.push("h.status = 'pending' AND h.released_by IS NOT NULL AND h.released_by <> ''");
      } else if (status === 'approved') {
        where.push("h.status = 'approved'");
      } else if (status === 'rejected') {
        where.push("h.status = 'rejected'");
      }
    }

    const q = String(search || '').trim();
    if (q) {
      const like = `%${q}%`;
      if (searchField === 'vn') {
        where.push('h.vn LIKE ?'); params.push(like);
      } else if (searchField === 'hn') {
        where.push('h.hn LIKE ?'); params.push(like);
      } else if (searchField === 'lab_number') {
        where.push('h.lab_number LIKE ?'); params.push(like);
      } else if (searchField === 'patient_name') {
        where.push('h.patient_name LIKE ?'); params.push(like);
      } else if (searchField === 'device_code') {
        where.push('(h.device_code LIKE ? OR dm.device_name LIKE ? OR dm.facility_location LIKE ?)');
        params.push(like, like, like);
      } else {
        where.push('(h.vn LIKE ? OR h.hn LIKE ? OR h.an LIKE ? OR h.lab_number LIKE ? OR h.patient_name LIKE ? OR h.device_code LIKE ? OR dm.facility_location LIKE ? OR h.lab_name LIKE ?)');
        params.push(like, like, like, like, like, like, like, like);
      }
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const pool = getPool();

    const rows = await pool.query(
      `SELECT h.held_id, h.device_code, dm.device_name, dm.device_model, dm.facility_location,
              h.lab_number, h.received_at, h.status,
              h.approved_by, h.approved_at, h.review_note, h.his_sent_at,
              h.hn, h.an, h.vn, h.patient_name, h.sex, h.birthdate, h.ward_name,
              h.diag, h.height_cm, h.weight_kg, h.patient_type, h.clinician,
              h.labcode, h.lab_name, h.order_by, h.order_at, h.receive_by, h.receive_at,
              h.lab_comment, h.released_by, h.released_at,
              COUNT(i.item_id) AS total_items,
              SUM(CASE WHEN i.action_status IN ('released', 'approved') THEN 1 ELSE 0 END) AS reported_items,
              SUM(CASE WHEN i.action_status = 'approved' THEN 1 ELSE 0 END) AS approved_items,
              SUM(CASE WHEN i.edit = 'Y' THEN 1 ELSE 0 END) AS edited_items
       FROM ${db}.held_results h
       LEFT JOIN ${db}.devices_master dm ON dm.device_code = h.device_code
       LEFT JOIN ${db}.held_result_items i ON i.held_id = h.held_id
       ${whereSql}
       GROUP BY h.held_id
       ORDER BY h.received_at DESC, h.held_id DESC
       LIMIT 500`,
      params
    );

    const data = rows.map(formatVisitRow);
    const summary = {
      total: data.length,
      pending: data.filter((r) => r.workflow_status === 'pending').length,
      reported: data.filter((r) => r.workflow_status === 'reported').length,
      approved: data.filter((r) => r.workflow_status === 'approved').length,
      rejected: data.filter((r) => r.workflow_status === 'rejected').length
    };

    return ok(data, { summary });
  });

  // 2) ดึงรายละเอียด visit + held_result_items + ประวัติการแก้ไข
  app.get('/api/lab-receive/visits/:heldId', async (request, reply) => {
    const heldId = positiveInt(request.params?.heldId);
    if (!heldId) return bad(reply, 400, 'รหัส held_id ไม่ถูกต้อง');

    const db = getLabDbName();
    const pool = getPool();
    const detail = await fetchVisitDetail(pool, db, heldId);
    if (!detail) return bad(reply, 404, 'ไม่พบรายการผล Lab นี้');
    return ok(detail);
  });

  // 3) บันทึกการแก้ไขผลตรวจ (ยังไม่ Report)
  app.post('/api/lab-receive/visits/:heldId/save', async (request, reply) => {
    if (!canWrite(request.user)) return bad(reply, 403, 'สิทธิ์ Viewer ไม่สามารถแก้ไขผลตรวจได้');
    const heldId = positiveInt(request.params?.heldId);
    if (!heldId) return bad(reply, 400, 'รหัส held_id ไม่ถูกต้อง');

    const { items = [], lab_comment, review_note, edit_reason } = request.body || {};
    const db = getLabDbName();
    const conn = await getPool().getConnection();

    try {
      await ensureAuditSchema(conn, db);
      await conn.beginTransaction();
      const exists = await conn.query(`SELECT held_id, lab_number, hn FROM ${db}.held_results WHERE held_id = ? FOR UPDATE`, [heldId]);
      if (!exists.length) {
        await conn.rollback();
        return bad(reply, 404, 'ไม่พบรายการผล Lab นี้');
      }

      const { updatedCount } = await applyItemEdits(conn, db, heldId, items, request.user, edit_reason, exists[0]);

      if (lab_comment !== undefined || review_note !== undefined) {
        const sets = [];
        const vals = [];
        if (lab_comment !== undefined) { sets.push('lab_comment = ?'); vals.push(String(lab_comment || '').trim() || null); }
        if (review_note !== undefined) { sets.push('review_note = ?'); vals.push(String(review_note || '').trim() || null); }
        vals.push(heldId);
        await conn.query(`UPDATE ${db}.held_results SET ${sets.join(', ')} WHERE held_id = ?`, vals);
      }

      await conn.commit();
      const detail = await fetchVisitDetail(conn, db, heldId);
      return ok({ ...detail, updatedCount });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  });

  // 4) กด Report — บันทึกการแก้ไข (ถ้ามี) + อัปเดต action_status='released' + อัปเดต released_by (Report By)
  app.post('/api/lab-receive/visits/:heldId/report', async (request, reply) => {
    if (!canWrite(request.user)) return bad(reply, 403, 'สิทธิ์ Viewer ไม่สามารถรายงานผลตรวจได้');
    const heldId = positiveInt(request.params?.heldId);
    if (!heldId) return bad(reply, 400, 'รหัส held_id ไม่ถูกต้อง');

    const { itemIds, items = [], lab_comment, review_note, edit_reason } = request.body || {};
    const db = getLabDbName();
    const actorName = actorNameOf(request.user);
    const conn = await getPool().getConnection();

    try {
      await ensureAuditSchema(conn, db);
      await conn.beginTransaction();
      const exists = await conn.query(`SELECT held_id, lab_number, hn FROM ${db}.held_results WHERE held_id = ? FOR UPDATE`, [heldId]);
      if (!exists.length) {
        await conn.rollback();
        return bad(reply, 404, 'ไม่พบรายการผล Lab นี้');
      }

      // บันทึกการแก้ไขค้างไว้ก่อนรายงานผลเสมอ (บังคับระบุเหตุผลถ้ามีการแก้ไขค่าผล)
      await applyItemEdits(conn, db, heldId, items, request.user, edit_reason, exists[0]);

      const cleanIds = Array.isArray(itemIds) ? itemIds.map(positiveInt).filter(Boolean) : [];
      let reportRes;
      if (cleanIds.length) {
        const placeholders = cleanIds.map(() => '?').join(',');
        reportRes = await conn.query(
          `UPDATE ${db}.held_result_items
           SET action_status = 'released'
           WHERE held_id = ? AND item_id IN (${placeholders}) AND action_status <> 'approved'`,
          [heldId, ...cleanIds]
        );
      } else {
        reportRes = await conn.query(
          `UPDATE ${db}.held_result_items
           SET action_status = 'released'
           WHERE held_id = ? AND action_status <> 'approved'`,
          [heldId]
        );
      }

      const sets = ['released_by = ?', 'released_at = NOW()'];
      const vals = [actorName];
      if (lab_comment !== undefined) { sets.push('lab_comment = ?'); vals.push(String(lab_comment || '').trim() || null); }
      if (review_note !== undefined) { sets.push('review_note = ?'); vals.push(String(review_note || '').trim() || null); }
      vals.push(heldId);

      await conn.query(`UPDATE ${db}.held_results SET ${sets.join(', ')} WHERE held_id = ?`, vals);

      await writeActivityLog(conn, db, {
        heldId,
        labNumber: exists[0].lab_number,
        hn: exists[0].hn,
        actionType: 'REPORT',
        reason: edit_reason || null,
        detail: `รายงานผล (Report By: ${actorName}) จำนวน ${Number(reportRes?.affectedRows || 0)} รายการ`,
        user: request.user
      });

      await conn.commit();
      // Report บันทึกเฉพาะชื่อผู้ตรวจวิเคราะห์ (released_by) และวันที่/เวลา (released_at) ใน labdb
      // การส่งเข้า HIS (lbbk + labresult) จะทำเมื่อกด Approve
      const detail = await fetchVisitDetail(conn, db, heldId);
      return ok({ ...detail, reportedCount: Number(reportRes?.affectedRows || 0) });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  });

  // 5) กด Approve — ต้องผ่านการ Report ก่อนเสมอ อัปเดต approved_by (อาจเป็น user เดียวกันหรือคนละ user)
  app.post('/api/lab-receive/visits/:heldId/approve', async (request, reply) => {
    if (!canWrite(request.user)) return bad(reply, 403, 'สิทธิ์ Viewer ไม่สามารถอนุมัติผลตรวจได้');
    const heldId = positiveInt(request.params?.heldId);
    if (!heldId) return bad(reply, 400, 'รหัส held_id ไม่ถูกต้อง');

    const { itemIds, review_note } = request.body || {};
    const db = getLabDbName();
    const actorName = actorNameOf(request.user);
    const conn = await getPool().getConnection();

    try {
      await conn.beginTransaction();
      const visitRows = await conn.query(
        `SELECT held_id, released_by, status FROM ${db}.held_results WHERE held_id = ? FOR UPDATE`,
        [heldId]
      );
      if (!visitRows.length) {
        await conn.rollback();
        return bad(reply, 404, 'ไม่พบรายการผล Lab นี้');
      }

      const visit = visitRows[0];
      if (!visit.released_by || !String(visit.released_by).trim()) {
        await conn.rollback();
        return bad(reply, 400, 'กรุณากดปุ่ม Report เพื่อรายงานผลก่อนทำการ Approve');
      }

      const cleanIds = Array.isArray(itemIds) ? itemIds.map(positiveInt).filter(Boolean) : [];
      const targetItems = cleanIds.length
        ? await conn.query(
            `SELECT item_id, action_status FROM ${db}.held_result_items
             WHERE held_id = ? AND item_id IN (${cleanIds.map(() => '?').join(',')})`,
            [heldId, ...cleanIds]
          )
        : await conn.query(
            `SELECT item_id, action_status FROM ${db}.held_result_items WHERE held_id = ?`,
            [heldId]
          );

      if (!targetItems.length) {
        await conn.rollback();
        return bad(reply, 400, 'ไม่พบรายการผลตรวจที่เลือกสำหรับ Approve');
      }

      const unreported = targetItems.filter((it) => it.action_status === 'none');
      if (unreported.length) {
        await conn.rollback();
        return bad(reply, 400, `มี ${unreported.length} รายการที่ยังไม่ได้กด Report กรุณากด Report ก่อนทำการ Approve`);
      }

      const targetIds = targetItems.map((it) => Number(it.item_id));
      const approveRes = await conn.query(
        `UPDATE ${db}.held_result_items
         SET action_status = 'approved'
         WHERE held_id = ? AND item_id IN (${targetIds.map(() => '?').join(',')})`,
        [heldId, ...targetIds]
      );

      // ตรวจว่าทุกรายการใน held_id นี้ถูก approve ครบหรือยัง
      const countsRows = await conn.query(
        `SELECT COUNT(*) AS total,
                SUM(CASE WHEN action_status = 'approved' THEN 1 ELSE 0 END) AS approved
         FROM ${db}.held_result_items
         WHERE held_id = ?`,
        [heldId]
      );
      const allApproved = Number(countsRows[0]?.total || 0) > 0
        && Number(countsRows[0]?.approved || 0) === Number(countsRows[0]?.total || 0);

      const sets = ['approved_by = ?', 'approved_at = NOW()', 'status = ?'];
      const vals = [actorName, allApproved ? 'approved' : 'pending'];
      if (review_note !== undefined) {
        sets.push('review_note = ?');
        vals.push(String(review_note || '').trim() || null);
      }
      vals.push(heldId);

      await conn.query(`UPDATE ${db}.held_results SET ${sets.join(', ')} WHERE held_id = ?`, vals);

      await conn.commit();
      let detail = await fetchVisitDetail(conn, db, heldId);

      // ซิงค์ผลอนุมัติเข้า HIS (hi.lbbk.approve/approvedate/approvetime/finish + hi.labresult)
      let hisSync = { synced: false, reason: 'ไม่พบข้อมูล' };
      try {
        hisSync = await syncHeldResultToHis({
          visit: detail.visit,
          items: detail.items,
          mode: 'approve',
          allApproved,
          labConn: conn
        });
        if (hisSync.synced) {
          await conn.query(`UPDATE ${db}.held_results SET his_sent_at = NOW() WHERE held_id = ?`, [heldId]);
        }
      } catch (hisErr) {
        request.log.error(hisErr, 'HIS sync failed on approve');
        hisSync = { synced: false, reason: hisErr?.message || 'เชื่อมต่อ HIS ไม่สำเร็จ' };
      }

      await writeActivityLog(conn, db, {
        heldId,
        labNumber: detail.visit.lab_number,
        hn: detail.visit.hn,
        actionType: 'APPROVE',
        reason: review_note || null,
        detail: `อนุมัติผล (Approve By: ${actorName}) ${Number(approveRes?.affectedRows || 0)} รายการ${hisSync.synced ? ` · ส่ง HIS แล้ว (${hisSync.labresultUpserted} รายการ)` : ''}`,
        user: request.user
      });
      detail = await fetchVisitDetail(conn, db, heldId);

      return ok({ ...detail, approvedCount: Number(approveRes?.affectedRows || 0), hisSync });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  });

  // 6) ยกเลิก Approve (Unapprove) เพื่อกลับไปแก้ไขหรือ Report ใหม่ได้ — บังคับระบุเหตุผล
  app.post('/api/lab-receive/visits/:heldId/unapprove', async (request, reply) => {
    if (!canWrite(request.user)) return bad(reply, 403, 'สิทธิ์ Viewer ไม่สามารถยกเลิก Approve ได้');
    const heldId = positiveInt(request.params?.heldId);
    if (!heldId) return bad(reply, 400, 'รหัส held_id ไม่ถูกต้อง');

    const { itemIds, reason } = request.body || {};
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 2) {
      return bad(reply, 400, 'กรุณาระบุเหตุผลในการยกเลิก Approve เพื่อแก้ไขผล (อย่างน้อย 2 ตัวอักษร)');
    }
    const db = getLabDbName();
    const conn = await getPool().getConnection();

    try {
      await ensureAuditSchema(conn, db);
      await conn.beginTransaction();
      const exists = await conn.query(`SELECT held_id, lab_number, hn FROM ${db}.held_results WHERE held_id = ? FOR UPDATE`, [heldId]);
      if (!exists.length) {
        await conn.rollback();
        return bad(reply, 404, 'ไม่พบรายการผล Lab นี้');
      }

      const cleanIds = Array.isArray(itemIds) ? itemIds.map(positiveInt).filter(Boolean) : [];
      let unapproveRes;
      if (cleanIds.length) {
        unapproveRes = await conn.query(
          `UPDATE ${db}.held_result_items
           SET action_status = 'released'
           WHERE held_id = ? AND item_id IN (${cleanIds.map(() => '?').join(',')}) AND action_status = 'approved'`,
          [heldId, ...cleanIds]
        );
      } else {
        unapproveRes = await conn.query(
          `UPDATE ${db}.held_result_items
           SET action_status = 'released'
           WHERE held_id = ? AND action_status = 'approved'`,
          [heldId]
        );
      }

      const countsRows = await conn.query(
        `SELECT SUM(CASE WHEN action_status = 'approved' THEN 1 ELSE 0 END) AS approved
         FROM ${db}.held_result_items
         WHERE held_id = ?`,
        [heldId]
      );
      const remainingApproved = Number(countsRows[0]?.approved || 0);

      if (remainingApproved === 0) {
        await conn.query(
          `UPDATE ${db}.held_results
           SET status = 'pending', approved_by = NULL, approved_at = NULL
           WHERE held_id = ?`,
          [heldId]
        );
      } else {
        await conn.query(`UPDATE ${db}.held_results SET status = 'pending' WHERE held_id = ?`, [heldId]);
      }

      await writeActivityLog(conn, db, {
        heldId,
        labNumber: exists[0].lab_number,
        hn: exists[0].hn,
        actionType: 'UNAPPROVE',
        reason: cleanReason,
        detail: `ยกเลิก Approve เพื่อแก้ไขผล (${Number(unapproveRes?.affectedRows || 0)} รายการ)`,
        user: request.user
      });

      await conn.commit();
      let detail = await fetchVisitDetail(conn, db, heldId);

      // ยกเลิกสถานะ approve ใน HIS (hi.lbbk) ด้วย
      let hisSync = { synced: false };
      try {
        if (remainingApproved === 0) {
          hisSync = await syncHeldResultToHis({
            visit: detail.visit,
            items: detail.items,
            mode: 'unapprove',
            allApproved: false,
            labConn: conn
          });
        }
      } catch (hisErr) {
        request.log.error(hisErr, 'HIS sync failed on unapprove');
        hisSync = { synced: false, reason: hisErr?.message || 'เชื่อมต่อ HIS ไม่สำเร็จ' };
      }

      return ok({ ...detail, unapprovedCount: Number(unapproveRes?.affectedRows || 0), hisSync });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  });

  // 7) ย้อนกลับค่าเริ่มต้น (Reset to original machine values) — บังคับระบุเหตุผล
  app.post('/api/lab-receive/visits/:heldId/reset', async (request, reply) => {
    if (!canWrite(request.user)) return bad(reply, 403, 'สิทธิ์ Viewer ไม่สามารถรีเซ็ตผลตรวจได้');
    const heldId = positiveInt(request.params?.heldId);
    if (!heldId) return bad(reply, 400, 'รหัส held_id ไม่ถูกต้อง');

    const { itemIds, reason } = request.body || {};
    const cleanReason = String(reason || '').trim();
    if (cleanReason.length < 2) {
      return bad(reply, 400, 'กรุณาระบุเหตุผลในการย้อนกลับค่าเริ่มต้น (อย่างน้อย 2 ตัวอักษร)');
    }
    const db = getLabDbName();
    const conn = await getPool().getConnection();

    try {
      await ensureAuditSchema(conn, db);
      await conn.beginTransaction();
      const exists = await conn.query(`SELECT held_id, lab_number, hn FROM ${db}.held_results WHERE held_id = ? FOR UPDATE`, [heldId]);
      if (!exists.length) {
        await conn.rollback();
        return bad(reply, 404, 'ไม่พบรายการผล Lab นี้');
      }

      const cleanIds = Array.isArray(itemIds) ? itemIds.map(positiveInt).filter(Boolean) : [];
      const targetItems = cleanIds.length
        ? await conn.query(
            `SELECT item_id, action_status FROM ${db}.held_result_items
             WHERE held_id = ? AND item_id IN (${cleanIds.map(() => '?').join(',')})`,
            [heldId, ...cleanIds]
          )
        : await conn.query(
            `SELECT item_id, action_status FROM ${db}.held_result_items WHERE held_id = ?`,
            [heldId]
          );

      // หากมีรายการที่อนุมัติแล้ว ให้แจ้งให้กด Unapprove ก่อนเพื่อความปลอดภัย
      const approvedList = targetItems.filter((it) => it.action_status === 'approved');
      if (approvedList.length) {
        await conn.rollback();
        return bad(reply, 400, 'มีรายการที่ Approve แล้ว กรุณากด Unapprove พร้อมระบุเหตุผลก่อนย้อนกลับค่าเริ่มต้น');
      }

      let resetCount = 0;
      for (const item of targetItems) {
        const firstEdit = await conn.query(
          `SELECT old_value FROM ${db}.held_result_edits WHERE item_id = ? ORDER BY edit_id ASC LIMIT 1`,
          [item.item_id]
        );
        if (firstEdit.length) {
          await conn.query(
            `UPDATE ${db}.held_result_items
             SET result_value = ?, comment = NULL, edit = 'N', edited_by = NULL, edited_at = NULL, action_status = 'none'
             WHERE item_id = ? AND held_id = ?`,
            [firstEdit[0].old_value, item.item_id, heldId]
          );
        } else {
          await conn.query(
            `UPDATE ${db}.held_result_items
             SET comment = NULL, edit = 'N', edited_by = NULL, edited_at = NULL, action_status = 'none'
             WHERE item_id = ? AND held_id = ?`,
            [item.item_id, heldId]
          );
        }
        resetCount += 1;
      }

      // ถ้าไม่มีรายการใดที่ released/approved เหลืออยู่ ให้ล้าง released_by / released_at ด้วย
      const remainRows = await conn.query(
        `SELECT SUM(CASE WHEN action_status IN ('released', 'approved') THEN 1 ELSE 0 END) AS active_cnt
         FROM ${db}.held_result_items
         WHERE held_id = ?`,
        [heldId]
      );
      if (Number(remainRows[0]?.active_cnt || 0) === 0) {
        await conn.query(
          `UPDATE ${db}.held_results
           SET status = 'pending', released_by = NULL, released_at = NULL,
               approved_by = NULL, approved_at = NULL, lab_comment = NULL, review_note = NULL
           WHERE held_id = ?`,
          [heldId]
        );
      }

      await writeActivityLog(conn, db, {
        heldId,
        labNumber: exists[0].lab_number,
        hn: exists[0].hn,
        actionType: 'RESET',
        reason: cleanReason,
        detail: `ย้อนกลับค่าเริ่มต้นจากเครื่องตรวจ (${resetCount} รายการ)`,
        user: request.user
      });

      await conn.commit();
      const detail = await fetchVisitDetail(conn, db, heldId);
      return ok({ ...detail, resetCount });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  });

  // 8) บันทึก Log กิจกรรมการพิมพ์ใบรายงานผล
  app.post('/api/lab-receive/visits/:heldId/log-print', async (request, reply) => {
    const heldId = positiveInt(request.params?.heldId);
    if (!heldId) return bad(reply, 400, 'รหัส held_id ไม่ถูกต้อง');
    const db = getLabDbName();
    const pool = getPool();
    const rows = await pool.query(`SELECT held_id, lab_number, hn FROM ${db}.held_results WHERE held_id = ? LIMIT 1`, [heldId]);
    if (!rows.length) return bad(reply, 404, 'ไม่พบรายการผล Lab นี้');
    await writeActivityLog(pool, db, {
      heldId,
      labNumber: rows[0].lab_number,
      hn: rows[0].hn,
      actionType: 'PRINT',
      detail: 'พิมพ์ใบรายงานผลตรวจ Lab',
      user: request.user
    });
    return ok({ logged: true });
  });
}

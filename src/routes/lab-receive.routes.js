// Lab Receive endpoints — จัดการรับและตรวจสอบผล Lab จาก labdb.held_results & labdb.held_result_items
// Workflow: อ่านผล -> แก้ไขผลได้ (บันทึก audit ลง held_result_edits) -> กด Report (อัปเดต released_by/released_at และ action_status='released') -> กด Approve (อัปเดต approved_by/approved_at และ action_status='approved')
import { getPool } from '../db/pool.js';
import { canWrite } from '../services/auth.service.js';
import { getConfig } from '../config/env.js';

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
  const visitRows = await conn.query(
    `SELECT h.held_id, h.device_code, h.lab_number, h.received_at, h.status,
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

  const edits = await conn.query(
    `SELECT e.edit_id, e.item_id, i.test_name, e.old_value, e.new_value, e.edited_by, e.edited_at
     FROM ${db}.held_result_edits e
     JOIN ${db}.held_result_items i ON i.item_id = e.item_id
     WHERE i.held_id = ?
     ORDER BY e.edited_at DESC, e.edit_id DESC
     LIMIT 100`,
    [heldId]
  );

  return {
    visit: formatVisitRow(visitRows[0]),
    items: items.map((i) => ({
      item_id: Number(i.item_id),
      held_id: Number(i.held_id),
      test_name: i.test_name || '',
      result_value: i.result_value ?? '',
      unit: i.unit || '',
      ref_range: i.ref_range || '',
      flag: i.flag || '',
      previous_result: i.previous_result ?? '',
      comment: i.comment ?? '',
      edit: i.edit || 'N',
      edited_by: i.edited_by || null,
      edited_at: i.edited_at || null,
      action_status: i.action_status || 'none'
    })),
    edits: edits.map((e) => ({
      edit_id: Number(e.edit_id),
      item_id: Number(e.item_id),
      test_name: e.test_name || '',
      old_value: e.old_value ?? '',
      new_value: e.new_value ?? '',
      edited_by: e.edited_by || '',
      edited_at: e.edited_at || null
    }))
  };
}

/** บันทึกรายการที่แก้ไข (ใช้ร่วมกันระหว่าง /save และ /report) */
async function applyItemEdits(conn, db, heldId, itemsPayload, actorName) {
  if (!Array.isArray(itemsPayload) || !itemsPayload.length) return 0;

  const existingRows = await conn.query(
    `SELECT item_id, result_value, flag, comment, action_status
     FROM ${db}.held_result_items
     WHERE held_id = ?`,
    [heldId]
  );
  const existingMap = new Map(existingRows.map((r) => [Number(r.item_id), r]));
  let updatedCount = 0;

  for (const patch of itemsPayload) {
    const itemId = positiveInt(patch?.item_id);
    if (!itemId) continue;
    const current = existingMap.get(itemId);
    if (!current) continue;
    if (current.action_status === 'approved') continue;

    const nextResult = patch.result_value !== undefined ? String(patch.result_value ?? '').trim() : String(current.result_value ?? '');
    const nextFlag = patch.flag !== undefined ? String(patch.flag ?? '').trim().slice(0, 20) : String(current.flag ?? '');
    const nextComment = patch.comment !== undefined ? (String(patch.comment ?? '').trim() || null) : (current.comment ?? null);

    const oldResult = String(current.result_value ?? '');
    const oldFlag = String(current.flag ?? '');
    const oldComment = current.comment ?? null;

    const valueChanged = nextResult !== oldResult;
    const anyChanged = valueChanged || nextFlag !== oldFlag || nextComment !== oldComment;
    if (!anyChanged) continue;

    if (valueChanged) {
      await conn.query(
        `INSERT INTO ${db}.held_result_edits (item_id, old_value, new_value, edited_by, edited_at)
         VALUES (?, ?, ?, ?, NOW())`,
        [itemId, oldResult, nextResult, actorName]
      );
    }

    await conn.query(
      `UPDATE ${db}.held_result_items
       SET result_value = ?, flag = ?, comment = ?, edit = 'Y', edited_by = ?, edited_at = NOW()
       WHERE item_id = ? AND held_id = ?`,
      [nextResult, nextFlag, nextComment, actorName, itemId, heldId]
    );
    updatedCount += 1;
  }

  return updatedCount;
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
        where.push('h.device_code LIKE ?'); params.push(like);
      } else {
        where.push('(h.vn LIKE ? OR h.hn LIKE ? OR h.an LIKE ? OR h.lab_number LIKE ? OR h.patient_name LIKE ? OR h.device_code LIKE ? OR h.lab_name LIKE ?)');
        params.push(like, like, like, like, like, like, like);
      }
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const pool = getPool();

    const rows = await pool.query(
      `SELECT h.held_id, h.device_code, h.lab_number, h.received_at, h.status,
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

    const { items = [], lab_comment, review_note } = request.body || {};
    const db = getLabDbName();
    const actorName = actorNameOf(request.user);
    const conn = await getPool().getConnection();

    try {
      await conn.beginTransaction();
      const exists = await conn.query(`SELECT held_id FROM ${db}.held_results WHERE held_id = ? FOR UPDATE`, [heldId]);
      if (!exists.length) {
        await conn.rollback();
        return bad(reply, 404, 'ไม่พบรายการผล Lab นี้');
      }

      const updatedCount = await applyItemEdits(conn, db, heldId, items, actorName);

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

    const { itemIds, items = [], lab_comment, review_note } = request.body || {};
    const db = getLabDbName();
    const actorName = actorNameOf(request.user);
    const conn = await getPool().getConnection();

    try {
      await conn.beginTransaction();
      const exists = await conn.query(`SELECT held_id FROM ${db}.held_results WHERE held_id = ? FOR UPDATE`, [heldId]);
      if (!exists.length) {
        await conn.rollback();
        return bad(reply, 404, 'ไม่พบรายการผล Lab นี้');
      }

      // บันทึกการแก้ไขค้างไว้ก่อนรายงานผลเสมอ
      await applyItemEdits(conn, db, heldId, items, actorName);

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

      await conn.commit();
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
      const detail = await fetchVisitDetail(conn, db, heldId);
      return ok({ ...detail, approvedCount: Number(approveRes?.affectedRows || 0) });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  });

  // 6) ยกเลิก Approve (Unapprove) เพื่อกลับไปแก้ไขหรือ Report ใหม่ได้
  app.post('/api/lab-receive/visits/:heldId/unapprove', async (request, reply) => {
    if (!canWrite(request.user)) return bad(reply, 403, 'สิทธิ์ Viewer ไม่สามารถยกเลิก Approve ได้');
    const heldId = positiveInt(request.params?.heldId);
    if (!heldId) return bad(reply, 400, 'รหัส held_id ไม่ถูกต้อง');

    const { itemIds } = request.body || {};
    const db = getLabDbName();
    const conn = await getPool().getConnection();

    try {
      await conn.beginTransaction();
      const exists = await conn.query(`SELECT held_id FROM ${db}.held_results WHERE held_id = ? FOR UPDATE`, [heldId]);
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

      await conn.commit();
      const detail = await fetchVisitDetail(conn, db, heldId);
      return ok({ ...detail, unapprovedCount: Number(unapproveRes?.affectedRows || 0) });
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  });
}

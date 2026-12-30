// HIS Lab Sync Service — ส่งผลตรวจจาก labdb.held_results / held_result_items เข้า HIS (hi.lbbk + hi.labresult)
// อ่านค่าเชื่อมต่อ HIS จาก labdb.lis_settings และ map รหัส test จาก labdb.lab_lis_mapping
import mariadb from 'mariadb';
import { getPool } from '../db/pool.js';
import { getLabDbName } from './auth.service.js';

let hisPool = null;
let hisPoolKey = '';

async function getHisSettings(conn) {
  const db = getLabDbName();
  const rows = await conn.query(
    `SELECT setting_id, his_host, his_port, his_db, his_user, his_pass
     FROM ${db}.lis_settings
     ORDER BY setting_id ASC
     LIMIT 1`
  );
  return rows[0] || null;
}

async function getHisPool(conn) {
  const cfg = await getHisSettings(conn);
  if (!cfg || !cfg.his_host || !cfg.his_db || !cfg.his_user) {
    return { pool: null, cfg: null, reason: 'ยังไม่ได้ตั้งค่าการเชื่อมต่อ HIS ในตาราง labdb.lis_settings' };
  }
  const key = `${cfg.his_host}:${cfg.his_port || 3306}/${cfg.his_db}@${cfg.his_user}`;
  if (!hisPool || hisPoolKey !== key) {
    if (hisPool) {
      const old = hisPool;
      hisPool = null;
      old.end().catch(() => {});
    }
    hisPool = mariadb.createPool({
      host: String(cfg.his_host).trim(),
      port: Number(cfg.his_port || 3306),
      user: String(cfg.his_user).trim(),
      password: String(cfg.his_pass || ''),
      database: String(cfg.his_db).trim(),
      connectionLimit: 4,
      connectTimeout: 8000,
      dateStrings: true
    });
    hisPoolKey = key;
  }
  return { pool: hisPool, cfg };
}

function formatBangkokDateParts(input) {
  let d = null;
  if (input) {
    const raw = String(input).trim();
    // MariaDB dateStrings คืนค่า 'YYYY-MM-DD HH:mm:ss' ซึ่งเป็นเวลา Bangkok อยู่แล้ว
    const m = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/);
    if (m) {
      return { dateStr: m[1], hhmmStr: `${m[2]}${m[3]}`, hhmmInt: Number(`${m[2]}${m[3]}`) };
    }
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) d = parsed;
  }
  const now = d || new Date();
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value || '00';
  const dateStr = `${get('year')}-${get('month')}-${get('day')}`;
  const hhmmStr = `${get('hour')}${get('minute')}`;
  return { dateStr, hhmmStr, hhmmInt: Number(hhmmStr) };
}

/**
 * ส่งผลตรวจเข้า HIS (lbbk + labresult)
 * @param {object} opts
 * @param {object} opts.visit - แถวจาก held_results
 * @param {Array}  opts.items - แถวจาก held_result_items ที่จะส่ง
 * @param {'report'|'approve'|'unapprove'} opts.mode
 * @param {boolean} opts.allApproved - อนุมัติครบทุกรายการแล้วหรือไม่ (ตั้ง finish=1)
 * @param {object} [opts.labConn] - connection ของ labdb (ถ้ามี)
 */
export async function syncHeldResultToHis({ visit, items = [], mode, allApproved = false, labConn = null }) {
  const conn = labConn || getPool();
  const ln = Number(String(visit?.lab_number || '').trim());
  if (!Number.isInteger(ln) || ln <= 0) {
    return { synced: false, reason: 'เลข Lab Number (ln) ไม่ใช่ตัวเลขที่ถูกต้องสำหรับ HIS' };
  }

  const labcode = String(visit?.labcode || '').trim();
  const { pool, cfg, reason } = await getHisPool(conn);
  if (!pool) return { synced: false, reason };

  const db = getLabDbName();
  const reportTime = formatBangkokDateParts(visit?.released_at);
  const approveTime = formatBangkokDateParts(visit?.approved_at);

  const hisConn = await pool.getConnection();
  try {
    await hisConn.beginTransaction();

    // ตรวจสอบว่ามีใบสั่ง lbbk ใน HIS หรือไม่
    const lbbkRows = labcode
      ? await hisConn.query('SELECT ln, labcode, reportby, srvdate, srvtime FROM lbbk WHERE ln = ? AND labcode = ? LIMIT 1', [ln, labcode])
      : await hisConn.query('SELECT ln, labcode, reportby, srvdate, srvtime FROM lbbk WHERE ln = ? LIMIT 1', [ln]);

    if (!lbbkRows.length) {
      await hisConn.rollback();
      return {
        synced: false,
        host: cfg.his_host,
        ln,
        labcode,
        reason: `ไม่พบรายการ ln=${ln}${labcode ? ` (labcode=${labcode})` : ''} ในตาราง hi.lbbk`
      };
    }

    const targetLabcode = String(lbbkRows[0].labcode || labcode).trim();

    // โหลด mapping test_name (mcode) -> lab_code_local (testcode) จาก labdb.lab_lis_mapping ด้วย targetLabcode จริงจาก hi.lbbk
    const mapRows = targetLabcode
      ? await conn.query(
          `SELECT labcode, testcode, mcode, testlabel, labname
           FROM ${db}.lab_lis_mapping
           WHERE labcode = ? AND mcode IS NOT NULL AND TRIM(mcode) <> ''`,
          [targetLabcode]
        )
      : [];

    const mapByMcode = new Map();
    for (const m of mapRows) {
      const key = String(m.mcode || '').trim().toLowerCase();
      if (key && m.testcode && !mapByMcode.has(key)) {
        mapByMcode.set(key, {
          testcode: String(m.testcode).trim().slice(0, 20),
          labname: String(m.labname || visit.lab_name || '').trim().slice(0, 255)
        });
      }
    }

    const reportBy = String(visit.released_by || '').trim().slice(0, 100);
    const approveBy = String(visit.approved_by || '').trim().slice(0, 100);
    const labComment = String(visit.lab_comment || '').trim().slice(0, 255);

    let labresultUpserted = 0;
    const unmappedTests = [];

    if (mode === 'report' || mode === 'approve') {
      const eligibleItems = items.filter((it) =>
        mode === 'approve'
          ? it.action_status === 'approved' || it.action_status === 'released'
          : it.action_status === 'released' || it.action_status === 'approved'
      );

      for (const item of eligibleItems) {
        const key = String(item.test_name || '').trim().toLowerCase();
        const mapped = mapByMcode.get(key);
        if (!mapped) {
          unmappedTests.push(item.test_name);
          continue;
        }

        const labNameVal = mapped.labname || String(visit.lab_name || '').trim().slice(0, 255);
        const resultVal = String(item.result_value ?? '');
        const unitVal = String(item.unit || '').slice(0, 255);
        const normalVal = String(item.ref_range || '').slice(0, 255);
        const commentVal = item.comment != null && String(item.comment).trim() !== '' ? String(item.comment) : ' ';

        await hisConn.query(
          `INSERT INTO labresult (ln, labcode, lab_code_local, lab_name, labresult, unit, normal, comment)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE
             lab_name = VALUES(lab_name),
             labresult = VALUES(labresult),
             unit = VALUES(unit),
             normal = VALUES(normal),
             comment = VALUES(comment)`,
          [ln, targetLabcode, mapped.testcode, labNameVal, resultVal, unitVal, normalVal, commentVal]
        );
        labresultUpserted += 1;
      }
    }

    let lbbkRes;
    if (mode === 'report') {
      lbbkRes = await hisConn.query(
        `UPDATE lbbk
         SET reportby = ?,
             srvdate = ?,
             srvtime = ?,
             labcomment = CASE WHEN ? <> '' THEN ? ELSE labcomment END,
             lcomment = CASE WHEN ? <> '' THEN '1' ELSE lcomment END
         WHERE ln = ? AND labcode = ?`,
        [reportBy, reportTime.dateStr, reportTime.hhmmInt, labComment, labComment, labComment, ln, targetLabcode]
      );
    } else if (mode === 'approve') {
      lbbkRes = await hisConn.query(
        `UPDATE lbbk
         SET reportby = CASE WHEN ? <> '' THEN ? ELSE reportby END,
             srvdate = ?,
             srvtime = ?,
             approve = ?,
             approvedate = ?,
             approvetime = ?,
             finish = ?,
             labcomment = CASE WHEN ? <> '' THEN ? ELSE labcomment END,
             lcomment = CASE WHEN ? <> '' THEN '1' ELSE lcomment END
         WHERE ln = ? AND labcode = ?`,
        [
          reportBy, reportBy,
          reportTime.dateStr, reportTime.hhmmInt,
          approveBy, approveTime.dateStr, approveTime.hhmmStr,
          allApproved ? 1 : 0,
          labComment, labComment, labComment,
          ln, targetLabcode
        ]
      );
    } else if (mode === 'unapprove') {
      lbbkRes = await hisConn.query(
        `UPDATE lbbk
         SET approve = NULL,
             approvedate = '0000-00-00',
             approvetime = '',
             finish = 0
         WHERE ln = ? AND labcode = ?`,
        [ln, targetLabcode]
      );
    }

    await hisConn.commit();

    return {
      synced: true,
      host: cfg.his_host,
      database: cfg.his_db,
      ln,
      labcode: targetLabcode,
      lbbkUpdated: Number(lbbkRes?.affectedRows || 0),
      labresultUpserted,
      unmappedTests
    };
  } catch (err) {
    await hisConn.rollback().catch(() => {});
    throw err;
  } finally {
    hisConn.release();
  }
}

export async function closeHisPool() {
  if (hisPool) {
    const p = hisPool;
    hisPool = null;
    hisPoolKey = '';
    await p.end().catch(() => {});
  }
}

/**
 * ดึงผลตรวจย้อนหลังของ HN จาก HIS (hi.lbbk + hi.labresult) เพื่อใช้เติม Pre1/Pre2/Pre3
 * คืนค่า Map<lowerTestName, Array<{ value, at, ln }>>
 */
export async function fetchHisPreviousResults({ hn, excludeLn, labcode, labConn = null }) {
  const resultMap = new Map();
  const hnNum = Number(String(hn || '').trim());
  if (!Number.isInteger(hnNum) || hnNum <= 0) return resultMap;

  const conn = labConn || getPool();
  const { pool } = await getHisPool(conn);
  if (!pool) return resultMap;

  const db = getLabDbName();
  const cleanLabcode = String(labcode || '').trim();
  const mapRows = cleanLabcode
    ? await conn.query(
        `SELECT testcode, mcode
         FROM ${db}.lab_lis_mapping
         WHERE labcode = ? AND mcode IS NOT NULL AND TRIM(mcode) <> ''`,
        [cleanLabcode]
      )
    : [];

  const testcodeToMcode = new Map();
  for (const m of mapRows) {
    const tc = String(m.testcode || '').trim().toLowerCase();
    const mc = String(m.mcode || '').trim().toLowerCase();
    if (tc && mc && !testcodeToMcode.has(tc)) testcodeToMcode.set(tc, mc);
  }
  if (!testcodeToMcode.size) return resultMap;

  const lnNum = Number(String(excludeLn || '').trim());
  const hasExcludeLn = Number.isInteger(lnNum) && lnNum > 0;
  const rows = await pool.query(
    `SELECT b.ln, b.vstdttm, b.srvdate, r.lab_code_local, r.labresult
     FROM lbbk b
     JOIN labresult r ON r.ln = b.ln AND r.labcode = b.labcode
     WHERE b.hn = ?
       ${cleanLabcode ? 'AND b.labcode = ?' : ''}
       ${hasExcludeLn ? 'AND b.ln <> ?' : ''}
       AND r.labresult IS NOT NULL AND TRIM(r.labresult) <> ''
     ORDER BY b.vstdttm DESC, b.ln DESC
     LIMIT 180`,
    [hnNum, ...(cleanLabcode ? [cleanLabcode] : []), ...(hasExcludeLn ? [lnNum] : [])]
  );

  for (const row of rows) {
    const tc = String(row.lab_code_local || '').trim().toLowerCase();
    const mcode = testcodeToMcode.get(tc);
    if (!mcode) continue;
    if (!resultMap.has(mcode)) resultMap.set(mcode, []);
    const list = resultMap.get(mcode);
    if (list.length >= 3) continue;
    const rowLn = String(row.ln || '');
    if (list.some((x) => x.ln && x.ln === rowLn)) continue;
    list.push({
      value: String(row.labresult).trim(),
      at: row.vstdttm || row.srvdate || null,
      ln: rowLn
    });
  }

  return resultMap;
}

/**
 * ดึงเลขบัตรประชาชน (pop_id / CID) จากตาราง hi.pt ด้วย HN เพื่อสร้าง URL รูปผู้ป่วยจาก MinIO
 */
export async function fetchHisPatientCid({ hn, labConn = null }) {
  const hnNum = Number(String(hn || '').trim());
  if (!Number.isInteger(hnNum) || hnNum <= 0) return null;

  const conn = labConn || getPool();
  const { pool } = await getHisPool(conn);
  if (!pool) return null;

  const rows = await pool.query('SELECT pop_id FROM pt WHERE hn = ? LIMIT 1', [hnNum]);
  const cid = String(rows[0]?.pop_id || '').replace(/\D+/g, '').trim();
  return cid || null;
}

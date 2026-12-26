// Ingest: ดึงผล QC จาก source DB (MariaDB — โครงสร้างคอลัมน์แบบ hi.labresult)
// → map เข้า qc_results (dedupe ด้วย source_ref) → ประเมิน Westgard ท้าย batch
import { createExternalPool, getPool } from '../db/pool.js';
import { evaluateSeries } from './westgard.service.js';

// mapping เริ่มต้น: key = ฟิลด์ปลายทาง, value = ชื่อคอลัมน์ในตารางต้นทาง
// แก้ไขได้ต่อ source ผ่านหน้าตั้งค่า (รองรับ field ใหม่จากเครื่อง blood gas ในอนาคต)
export const DEFAULT_MAPPING = {
  source_ref: 'ln',
  labcode: 'labcode',
  lab_name: 'lab_name',
  result_value: 'labresult',
  uom: 'unit',
  reference_range: 'normal',
  sample_date: 'result_datetime',
  instrument_code: 'instrument_code',
  instrument_name: 'instrument_name',
  device_type: 'device_type',
  control_lot: 'control_lot',
  strip_lot: 'strip_lot',
  level: 'level',
  operator_id: 'operator_id',
  sample_type: 'sample_type',
  comment: 'comment'
};

const SAFE_SQL_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** ตรวจสอบชื่อตารางหรือคอลัมน์ก่อนนำไปสร้าง query ป้องกัน SQL injection */
export function isValidSqlIdentifier(name) {
  return typeof name === 'string' && SAFE_SQL_IDENT.test(name);
}

/** ซิงค์ข้อมูลจาก source หนึ่งอัน — คืนสรุปผลการทำงาน */
export async function syncSource(sourceId, { pool = getPool() } = {}) {
  const startedAt = new Date();
  const sources = await pool.query('SELECT * FROM ingest_sources WHERE id = ?', [sourceId]);
  const source = sources[0];
  if (!source) {
    const err = new Error('ไม่พบแหล่งข้อมูลที่ระบุ');
    err.statusCode = 404;
    throw err;
  }
  if (!isValidSqlIdentifier(source.table_name)) {
    const err = new Error('ชื่อตารางต้นทางไม่ถูกต้อง');
    err.statusCode = 400;
    throw err;
  }

  await pool.query('INSERT INTO ingest_logs (source_id, started_at, status) VALUES (?, ?, ?)', [sourceId, startedAt, 'running']);
  const logRows = await pool.query('SELECT id FROM ingest_logs WHERE source_id = ? ORDER BY id DESC LIMIT 1', [sourceId]);
  const logId = logRows[0].id;

  let mapping;
  try { mapping = { ...DEFAULT_MAPPING, ...JSON.parse(source.column_mapping || '{}') }; }
  catch { mapping = { ...DEFAULT_MAPPING }; }

  const external = createExternalPool(source);
  let fetched = 0; let inserted = 0; let skipped = 0;
  const skipReasons = {};
  try {
    const cols = [...new Set(Object.values(mapping))];
    if (!cols.length || !cols.every(isValidSqlIdentifier) || !isValidSqlIdentifier(mapping.source_ref)) {
      const err = new Error('ชื่อคอลัมน์ใน column_mapping ไม่ถูกต้อง');
      err.statusCode = 400;
      throw err;
    }
    const selectList = cols.map((c) => `\`${c}\``).join(', ');
    const raw = await external.query(`SELECT ${selectList} FROM \`${source.table_name}\` ORDER BY \`${mapping.source_ref}\``);
    fetched = raw.length;

    // ---- โหลด lookup cache ----
    const analyteRows = await pool.query('SELECT id, code, display_name, uom, decimals, source_code FROM analytes WHERE is_active = 1');
    const analyteByCode = new Map(analyteRows.filter((a) => a.source_code).map((a) => [a.source_code, a]));
    const analyteByName = new Map(analyteRows.map((a) => [a.code, a]));
    const lotRows = await pool.query('SELECT id, lot_number, qc_name FROM qc_lots');
    const lotByNumber = new Map(lotRows.map((l) => [l.lot_number, l]));
    const instRows = await pool.query('SELECT id, code, name, device_type, facility FROM instruments');
    const instByCode = new Map(instRows.map((i) => [i.code, i]));

    const existing = await pool.query('SELECT source_ref FROM qc_results WHERE source_id = ?', [sourceId]);
    const seen = new Set(existing.map((r) => r.source_ref));

    const rowsToInsert = [];
    for (const row of raw) {
      const ref = String(row[mapping.source_ref] ?? '').trim();
      if (!ref || seen.has(ref)) { skipped++; countSkip(skipReasons, 'duplicate'); continue; }
      const textValue = String(row[mapping.result_value] ?? '').trim();
      const value = Number.parseFloat(textValue);
      if (!Number.isFinite(value)) { skipped++; countSkip(skipReasons, 'ค่าผลไม่ใช่ตัวเลข'); continue; }
      const analyte = analyteByCode.get(String(row[mapping.labcode] ?? '').trim()) || analyteByName.get(String(row[mapping.lab_name] ?? '').trim());
      if (!analyte) { skipped++; countSkip(skipReasons, 'ไม่พบ analyte ที่จับคู่ได้'); continue; }
      const lotNumber = String(row[mapping.control_lot] ?? '').trim();
      const lot = lotByNumber.get(lotNumber);
      if (!lot) { skipped++; countSkip(skipReasons, `ไม่พบ lot ${lotNumber || '(ว่าง)'} ในระบบ`); continue; }
      const instCode = String(row[mapping.instrument_code] ?? '').trim();
      if (!instCode) { skipped++; countSkip(skipReasons, 'ไม่มีรหัสเครื่อง'); continue; }
      let inst = instByCode.get(instCode);
      if (!inst) {
        // เครื่องใหม่ที่ยังไม่มีใน master — สร้างให้อัตโนมัติ (แก้ไขรายละเอียดได้ภายหลัง)
        const res = await pool.query('INSERT INTO instruments (code, name, device_type) VALUES (?, ?, ?)',
          [instCode, String(row[mapping.instrument_name] ?? instCode).trim(), String(row[mapping.device_type] ?? '').trim()]);
        inst = { id: Number(res.insertId), code: instCode, name: String(row[mapping.instrument_name] ?? instCode).trim(), device_type: String(row[mapping.device_type] ?? '').trim(), facility: null };
        instByCode.set(instCode, inst);
      }
      const level = Number.parseInt(row[mapping.level], 10);
      rowsToInsert.push({
        sourceRef: ref,
        sampleDate: String(row[mapping.sample_date] ?? '').slice(0, 19).replace('T', ' '),
        operatorId: String(row[mapping.operator_id] ?? '').trim(),
        sampleType: String(row[mapping.sample_type] ?? 'LQC').trim() || 'LQC',
        stripLot: String(row[mapping.strip_lot] ?? '').trim(),
        controlLot: lotNumber,
        facility: inst.facility || String(row[mapping.facility] ?? '').trim() || null,
        instrumentId: inst.id,
        analyteId: analyte.id,
        lotId: lot.id,
        level: Number.isFinite(level) && level >= 1 && level <= 3 ? level : null,
        testName: analyte.code,
        resultValue: value,
        referenceRange: String(row[mapping.reference_range] ?? '').trim() || null,
        uom: String(row[mapping.uom] ?? '').trim() || analyte.uom || '',
        deviceType: String(row[mapping.device_type] ?? '').trim(),
        deviceId: instCode,
        comment: String(row[mapping.comment] ?? '').trim() || null
      });
    }

    if (rowsToInsert.length) {
      await pool.batch(
        `INSERT INTO qc_results
          (sample_date, operator_id, sample_type, strip_lot, control_lot, facility, instrument_id, analyte_id,
           qc_lot_id, level, test_name, result_value, reference_range, uom, device_type, device_id, comment,
           source_id, source_ref, interpretation, eval_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pass', 'pending')`,
        rowsToInsert.map((r) => [r.sampleDate, r.operatorId, r.sampleType, r.stripLot, r.controlLot, r.facility,
          r.instrumentId, r.analyteId, r.lotId, r.level, r.testName, r.resultValue, r.referenceRange, r.uom,
          r.deviceType, r.deviceId, r.comment, sourceId, r.sourceRef])
      );
      inserted = rowsToInsert.length;
    }

    // ---- ประเมิน Westgard ทุกกลุ่มที่เกี่ยวข้อง (ทั้งข้อมูลใหม่และจุดเดิมในหน้าต่างเดียวกัน) ----
    const groups = new Set(rowsToInsert
      .filter((r) => r.instrumentId && r.lotId && r.level !== null && r.analyteId)
      .map((r) => `${r.instrumentId}|${r.lotId}|${r.level}|${r.analyteId}`));
    for (const key of groups) {
      const [instrumentId, lotId, level, analyteId] = key.split('|').map(Number);
      if (!instrumentId || !lotId || !Number.isFinite(level) || !analyteId) continue;
      await reevaluateGroup(pool, { instrumentId, lotId, level, analyteId });
    }
  } catch (error) {
    await pool.query('UPDATE ingest_logs SET finished_at = ?, status = ?, message = ? WHERE id = ?',
      [new Date(), 'error', String(error.message || error), logId]);
    throw error;
  } finally {
    await external.end();
  }

  const message = `ดึง ${fetched} แถว · เพิ่มใหม่ ${inserted} · ข้าม ${skipped}` +
    (Object.keys(skipReasons).length ? ` (${Object.entries(skipReasons).map(([k, v]) => `${k}: ${v}`).join(', ')})` : '');
  await pool.query('UPDATE ingest_logs SET finished_at = ?, rows_fetched = ?, rows_inserted = ?, rows_skipped = ?, status = ?, message = ? WHERE id = ?',
    [new Date(), fetched, inserted, skipped, 'success', message, logId]);
  await pool.query('UPDATE ingest_sources SET last_sync_at = ? WHERE id = ?', [new Date(), sourceId]);
  return { fetched, inserted, skipped, skipReasons, message };
}

function countSkip(map, reason) { map[reason] = (map[reason] || 0) + 1; }

/**
 * ประเมิน Westgard ใหม่สำหรับกลุ่มหนึ่ง (instrument + lot + level + analyte)
 * - rule_flags / z_score อัปเดตทุกจุด (เป็นข้อเท็จจริงที่คำนวณได้)
 * - eval_status ของจุดที่ผู้ใช้ review ด้วยตัวเองแล้ว (reviewed_by NOT NULL) จะไม่ถูกเขียนทับ
 */
export async function reevaluateGroup(pool, { instrumentId, lotId, level, analyteId }) {
  const targetRows = await pool.query(
    'SELECT * FROM qc_lot_targets WHERE qc_lot_id = ? AND level = ? AND analyte_id = ?', [lotId, level, analyteId]);
  const target = targetRows[0];
  const settingRows = await pool.query('SELECT westgard FROM analyte_settings WHERE analyte_id = ?', [analyteId]);
  let rules = {};
  try { rules = JSON.parse(settingRows[0]?.westgard || '{}'); } catch { rules = {}; }

  const results = await pool.query(
    `SELECT id, result_value, reviewed_by, eval_status, comment FROM qc_results
     WHERE instrument_id = ? AND qc_lot_id = ? AND level = ? AND analyte_id = ?
     ORDER BY sample_date, id`, [instrumentId, lotId, level, analyteId]);
  if (!results.length || !target) return;

  const evaluated = evaluateSeries(
    results.map((r) => ({ id: r.id, value: r.result_value })), target, rules);

  const resultsById = new Map(results.map((r) => [r.id, r]));
  const updates = evaluated.map((point) => {
    const row = resultsById.get(point.id);
    const flagsJson = point.flags.length ? JSON.stringify(point.flags) : null;
    let interpretation; let evalStatus;
    if (row.reviewed_by != null) {
      // ผู้ใช้ review ไว้แล้ว — คงสถานะที่ตัดสินไว้ (override) แต่อัปเดต flag ตามข้อเท็จจริง
      evalStatus = row.eval_status;
      interpretation = evalStatus === 'accepted' ? 'Pass' : 'Out';
    } else if (point.reject) { interpretation = 'Out'; evalStatus = 'rejected'; }
    else if (point.warning) { interpretation = 'Review'; evalStatus = 'pending'; }
    else { interpretation = 'Pass'; evalStatus = 'accepted'; }
    return [flagsJson, point.z, interpretation, evalStatus, point.warning && !point.reject ? 1 : 0, point.id];
  });
  await pool.batch(
    `UPDATE qc_results
     SET rule_flags = ?, z_score = ?, interpretation = ?, eval_status = ?, is_warning = ?
     WHERE id = ?`, updates);
}

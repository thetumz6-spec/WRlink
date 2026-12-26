// QC endpoints — อ่านจาก bloodgas_qc (ไม่ใช่ mock แล้ว)
// results: ตารางผล + filters | summary: สถิติจริง quoted vs calculated + bias/sigma
// detail: series สำหรับ Levey-Jennings (±1-3SD, Westgard flags) | review: accept/reject
import { getPool } from '../db/pool.js';
import { calcStats, calcBiasSigma } from '../services/stats.service.js';
import { evaluateSeries, evaluateCrossLevelRuns } from '../services/westgard.service.js';
import { reevaluateGroup } from '../services/ingest.service.js';
import { canWrite } from '../services/auth.service.js';
import { getConfig } from '../config/env.js';
import { labdbResults, labdbSummary, labdbDetail, labdbCompareLevels } from '../services/labdb.service.js';

const ok = (data, meta) => ({ status: 'success', data, ...(meta ? { meta } : {}) });
const bad = (reply, code, message) => reply.code(code).send({ status: 'error', message });
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const numOrNull = (value) => {
  if (value === undefined || value === null || value === '' || value === 'All') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const positiveInt = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};
function validateDateParams(query) {
  for (const field of ['date', 'from', 'to']) {
    const val = query?.[field];
    if (val !== undefined && val !== null && val !== '' && !ISO_DATE_RE.test(String(val))) {
      return `รูปแบบวันที่ ${field} ไม่ถูกต้อง (ต้องเป็น YYYY-MM-DD)`;
    }
  }
  return null;
}

const RESULTS_SELECT = `
  SELECT r.id, r.sample_date, r.operator_id, r.sample_type, r.strip_lot, r.control_lot, r.facility,
         r.level, r.test_name, r.result_value, r.reference_range, r.uom,
         r.interpretation, r.eval_status, r.rule_flags, r.z_score, r.is_warning, r.comment,
         r.reviewed_at, r.device_type, r.device_id,
         a.id AS analyte_id, a.code AS analyte_code, a.display_name AS analyte_name,
         i.id AS instrument_id, i.code AS instrument_code, i.name AS instrument_name,
         l.id AS lot_id, l.lot_number, l.qc_name,
         ru.display_name AS reviewer_name
  FROM qc_results r
  JOIN analytes a ON a.id = r.analyte_id
  LEFT JOIN instruments i ON i.id = r.instrument_id
  LEFT JOIN qc_lots l ON l.id = r.qc_lot_id
  LEFT JOIN users ru ON ru.id = r.reviewed_by`;

// FROM+JOIN ที่ใช้ร่วมกับ buildFilters (ทุก query ที่ใช้ where ต้องมี join ครบ)
const FILTER_FROM = `
  FROM qc_results r
  JOIN analytes a ON a.id = r.analyte_id
  LEFT JOIN instruments i ON i.id = r.instrument_id
  LEFT JOIN qc_lots l ON l.id = r.qc_lot_id`;

function buildFilters(query) {
  const where = [];
  const params = [];
  const instrument = query.instrument || query.device;
  const test = query.test || query.analyte;
  if (instrument && instrument !== 'All') { where.push('i.code = ?'); params.push(String(instrument).trim()); }
  if (query.lot && query.lot !== 'All') {
    const lot = String(query.lot).trim();
    where.push('l.lot_number = ? OR r.strip_lot = ? OR r.control_lot = ?');
    params.push(lot, lot, lot);
  }
  if (query.facility && query.facility !== 'All') { where.push('r.facility = ?'); params.push(String(query.facility).trim()); }
  if (test && test !== 'All') { where.push('a.code = ?'); params.push(String(test).trim()); }
  if (query.status && query.status !== 'All') { where.push('r.interpretation = ?'); params.push(String(query.status).trim()); }
  const level = numOrNull(query.level);
  if (level !== null) { where.push('r.level = ?'); params.push(level); }
  if (query.search && String(query.search).trim()) {
    const like = `%${String(query.search).trim()}%`;
    where.push('a.code LIKE ? OR a.display_name LIKE ? OR i.code LIKE ? OR r.control_lot LIKE ? OR r.facility LIKE ? OR r.operator_id LIKE ? OR r.comment LIKE ?');
    params.push(like, like, like, like, like, like, like);
  }
  if (query.date) { where.push('DATE(r.sample_date) = ?'); params.push(query.date); }
  if (query.from) { where.push('DATE(r.sample_date) >= ?'); params.push(query.from); }
  if (query.to) { where.push('DATE(r.sample_date) <= ?'); params.push(query.to); }
  return { where: where.length ? `WHERE ${where.map((w) => `(${w})`).join(' AND ')}` : '', params };
}

export async function qcRoutes(fastify) {
  const liveLabdb = getConfig().qcDataSource === 'labdb';
  // ---------- รายการผล QC ----------
  fastify.get('/api/qc/results', async (request, reply) => {
    const query = request.query || {};
    const dateErr = validateDateParams(query);
    if (dateErr) return bad(reply, 400, dateErr);
    if (liveLabdb) {
      const live = await labdbResults(query);
      return ok(live.rows, live.meta);
    }
    const { where, params } = buildFilters(query);
    const rows = await getPool().query(`${RESULTS_SELECT} ${where} ORDER BY r.sample_date DESC, r.id DESC LIMIT 5000`, params);
    const [overview] = await getPool().query(
      `SELECT COUNT(*) AS total,
              SUM(r.interpretation = 'Pass') AS pass, SUM(r.interpretation = 'Review') AS review,
              SUM(r.interpretation = 'Out') AS outc,
              COUNT(DISTINCT r.instrument_id) AS active_devices,
              MIN(DATE(r.sample_date)) AS first_date, MAX(DATE(r.sample_date)) AS last_date
       ${FILTER_FROM} ${where}`, params);
    const total = Number(overview.total || 0);
    const pass = Number(overview.pass || 0);
    return ok(rows.map(mapResultRow), {
      total,
      pass, review: Number(overview.review || 0), out: Number(overview.outc || 0),
      passRate: total ? Math.round((pass / total) * 1000) / 10 : null,
      activeDevices: Number(overview.active_devices || 0),
      firstDate: overview.first_date, lastDate: overview.last_date,
      source: 'database'
    });
  });

  // ---------- สรุปต่อ test (quoted vs calculated + bias/sigma) ----------
  fastify.get('/api/qc/summary', async (request, reply) => {
    const query = request.query || {};
    const dateErr = validateDateParams(query);
    if (dateErr) return bad(reply, 400, dateErr);
    if (liveLabdb) return ok(await labdbSummary(query), { source: 'labdb' });
    const { where, params } = buildFilters(query);
    const rows = await getPool().query(
      `SELECT a.id AS analyte_id, a.code, a.display_name, a.uom, a.decimals, a.sort_order,
              COUNT(*) AS total,
              SUM(r.interpretation = 'Pass') AS pass, SUM(r.interpretation = 'Review') AS review,
              SUM(r.interpretation = 'Out') AS outc,
              AVG(r.result_value) AS calc_mean, STDDEV_SAMP(r.result_value) AS calc_sd,
              COUNT(DISTINCT r.qc_lot_id) AS lot_count, COUNT(DISTINCT r.level) AS level_count,
              MIN(DATE(r.sample_date)) AS first_date, MAX(DATE(r.sample_date)) AS last_date
       FROM qc_results r JOIN analytes a ON a.id = r.analyte_id
       LEFT JOIN instruments i ON i.id = r.instrument_id
       LEFT JOIN qc_lots l ON l.id = r.qc_lot_id
       ${where}
       GROUP BY a.id ORDER BY a.sort_order`, params);

    const settingsRows = await getPool().query(
      `SELECT s.analyte_id, s.tea_mode, s.tea_value, s.tea_unit, s.tea_note
       FROM analyte_settings s WHERE s.tea_value IS NOT NULL`);
    const teaByAnalyte = new Map(settingsRows.map((s) => [s.analyte_id, s]));

    // ค่า quoted ใช้ได้เมื่อช่วงข้อมูลอยู่ใน lot + level เดียว (หรือผู้ใช้เลือก lot+level มาแล้ว)
    const lotId = numOrNull(query.lotId);
    const level = numOrNull(query.level);
    let quotedContext = null;
    if (lotId !== null && level !== null) quotedContext = { lotId, level };
    else if (rows.length && rows.every((r) => Number(r.lot_count) === 1 && Number(r.level_count) === 1)) {
      const combo = await getPool().query(
        `SELECT DISTINCT r.qc_lot_id, r.level FROM qc_results r
         JOIN analytes a ON a.id = r.analyte_id
         LEFT JOIN instruments i ON i.id = r.instrument_id
         LEFT JOIN qc_lots l ON l.id = r.qc_lot_id ${where}`, params);
      if (combo.length === 1) quotedContext = { lotId: combo[0].qc_lot_id, level: combo[0].level };
    }

    let targets = new Map();
    if (quotedContext) {
      const targetRows = await getPool().query(
        'SELECT analyte_id, target_mean, target_sd, range_mode FROM qc_lot_targets WHERE qc_lot_id = ? AND level = ?',
        [quotedContext.lotId, quotedContext.level]);
      targets = new Map(targetRows.map((t) => [t.analyte_id, t]));
    }

    const data = rows.map((row) => {
      const decimals = Number(row.decimals ?? 2);
      const calcMean = row.calc_mean === null ? null : round(Number(row.calc_mean), decimals);
      const calcSd = row.calc_sd === null ? null : round(Number(row.calc_sd), decimals + 1);
      const calcCv = calcMean !== null && calcSd !== null && calcMean !== 0 ? round((calcSd / Math.abs(calcMean)) * 100, 2) : null;
      const target = targets.get(row.analyte_id);
      const quotedMean = target ? round(Number(target.target_mean), decimals) : null;
      const quotedSd = target ? round(Number(target.target_sd), decimals + 1) : null;
      const quotedCv = quotedMean !== null && quotedMean !== 0 && quotedSd !== null ? round((quotedSd / Math.abs(quotedMean)) * 100, 2) : null;
      const tea = teaByAnalyte.get(row.analyte_id);
      const bias = calcBiasSigma(
        { n: Number(row.total), mean: calcMean, sd: calcSd, cv: calcCv },
        { targetMean: quotedMean, teaValue: tea?.tea_value, teaUnit: tea?.tea_unit });
      const pass = Number(row.pass || 0); const review = Number(row.review || 0); const outc = Number(row.outc || 0);
      const total = Number(row.total);
      return {
        analyteId: row.analyte_id, test: row.code, testName: row.display_name, uom: row.uom, decimals,
        total, pass, review, out: outc,
        passRate: total ? round((pass / total) * 100, 1) : null,
        quoted: { mean: quotedMean, sd: quotedSd, cv: quotedCv },
        calculated: { n: total, mean: calcMean, sd: calcSd, cv: calcCv },
        bias: bias.biasPct === null ? null : round(bias.biasPct, 2),
        tea: tea ? { value: Number(tea.tea_value), unit: tea.tea_unit, mode: tea.tea_mode, note: tea.tea_note } : null,
        sigma: bias.sigma === null ? null : round(bias.sigma, 2),
        dateSpan: { from: row.first_date, to: row.last_date },
        quotedContext
      };
    });
    return ok(data, { quotedContext, source: 'database' });
  });

  // ---------- รายละเอียด + ข้อมูล Levey-Jennings ----------
  fastify.get('/api/qc/detail', async (request, reply) => {
    const query = request.query || {};
    if (!query.instrument || !query.test) return bad(reply, 400, 'ต้องระบุ instrument และ test');
    const dateErr = validateDateParams(query);
    if (dateErr) return bad(reply, 400, dateErr);
    if (liveLabdb) {
      const live = await labdbDetail(query);
      if (!live) return bad(reply, 404, 'ไม่พบข้อมูล QC ในเงื่อนไขที่เลือก');
      return ok(live, { source: 'labdb' });
    }
    const pool = getPool();

    const instRows = await pool.query('SELECT id, code, name, device_type, facility FROM instruments WHERE code = ?', [query.instrument]);
    const instrument = instRows[0];
    if (!instrument) return bad(reply, 404, 'ไม่พบเครื่องที่ระบุ');
    const analyteRows = await pool.query('SELECT id, code, display_name, uom, decimals FROM analytes WHERE code = ?', [query.test]);
    const analyte = analyteRows[0];
    if (!analyte) return bad(reply, 404, 'ไม่พบ test ที่ระบุ');

    const { where, params } = buildFilters({ instrument: query.instrument, test: query.test, from: query.from, to: query.to, lot: query.lot, level: query.level });
    // เลือก lot + level ที่มีข้อมูลมากที่สุด (ถ้าไม่ระบุ)
    let lotId = numOrNull(query.lotId); let level = numOrNull(query.level);
    const comboRows = await pool.query(
      `SELECT r.qc_lot_id, r.level, COUNT(*) AS c FROM qc_results r
       JOIN analytes a ON a.id = r.analyte_id
       LEFT JOIN instruments i ON i.id = r.instrument_id
       LEFT JOIN qc_lots l ON l.id = r.qc_lot_id ${where}
       GROUP BY r.qc_lot_id, r.level ORDER BY c DESC`, params);
    if (!comboRows.length) return bad(reply, 404, 'ไม่พบข้อมูล QC ในเงื่อนไขที่เลือก');
    if (lotId === null || level === null) { lotId = comboRows[0].qc_lot_id; level = comboRows[0].level; }

    const resultRows = await pool.query(
      `${RESULTS_SELECT}
       WHERE i.id = ? AND a.id = ? AND r.qc_lot_id = ? AND r.level = ?
         ${query.from ? 'AND DATE(r.sample_date) >= ?' : ''} ${query.to ? 'AND DATE(r.sample_date) <= ?' : ''}
       ORDER BY r.sample_date, r.id`,
      [instrument.id, analyte.id, lotId, level,
       ...(query.from ? [query.from] : []), ...(query.to ? [query.to] : [])]);
    if (!resultRows.length) return bad(reply, 404, 'ไม่พบข้อมูล QC ในเงื่อนไขที่เลือก');

    // ประวัติก่อนขอบ from (สูงสุด 12 จุด) — rule หลายจุด (4-1s, 10x) ต้องเห็นลำดับก่อนหน้า
    // เพื่อให้ผลการประเมินบนกราฟตรงกับที่เก็บไว้ (rule_flags) แม้หน้าต่างตัดอยู่กลาง pattern
    let lookbackRows = [];
    if (query.from) {
      lookbackRows = await pool.query(
        `${RESULTS_SELECT}
         WHERE i.id = ? AND a.id = ? AND r.qc_lot_id = ? AND r.level = ? AND DATE(r.sample_date) < ?
         ORDER BY r.sample_date DESC, r.id DESC LIMIT 12`,
        [instrument.id, analyte.id, lotId, level, query.from]);
      lookbackRows.reverse();
    }

    const lotRows = await pool.query('SELECT * FROM qc_lots WHERE id = ?', [lotId]);
    const lot = lotRows[0];
    const targetRows = await pool.query(
      'SELECT * FROM qc_lot_targets WHERE qc_lot_id = ? AND level = ? AND analyte_id = ?', [lotId, level, analyte.id]);
    const target = targetRows[0];
    const settingRows = await pool.query(
      `SELECT s.westgard, s.tea_mode, s.tea_value, s.tea_unit, s.tea_note FROM analyte_settings s WHERE s.analyte_id = ?`, [analyte.id]);
    const settings = settingRows[0] || {};
    let rules = {};
    try { rules = JSON.parse(settings.westgard || '{}'); } catch { rules = {}; }

    // ประเมินจาก (ประวัติ + หน้าต่าง) แต่แสดงเฉพาะจุดในหน้าต่าง
    const evaluated = evaluateSeries(
      [...lookbackRows, ...resultRows].map((r) => ({ id: r.id, value: r.result_value })), target, rules);
    const evalById = new Map(evaluated.map((p) => [p.id, p]));

    const decimals = Number(analyte.decimals ?? 2);
    const mean = target ? Number(target.target_mean) : null;
    const sd = target ? Number(target.target_sd) : null;
    const series = resultRows.map((row) => {
      const point = evalById.get(row.id) || {};
      return {
        id: row.id, sampleDate: row.sample_date, lotNumber: row.control_lot || row.lot_number || '',
        value: round(Number(row.result_value), decimals),
        z: point.z === undefined || point.z === null ? null : round(point.z, 3),
        flags: point.flags || [], reject: !!point.reject, warning: !!point.warning,
        operatorId: row.operator_id, interpretation: row.interpretation, evalStatus: row.eval_status,
        comment: row.comment, reviewedAt: row.reviewed_at, reviewer: row.reviewer_name
      };
    });
    const values = series.map((s) => s.value);
    const calc = calcStats(values);
    const bias = calcBiasSigma(calc, { targetMean: mean, teaValue: settings.tea_value, teaUnit: settings.tea_unit });

    return ok({
      instrument: { id: instrument.id, code: instrument.code, name: instrument.name, deviceType: instrument.device_type, facility: instrument.facility },
      analyte: { id: analyte.id, code: analyte.code, name: analyte.display_name, uom: analyte.uom, decimals },
      lot: lot ? { id: lot.id, lotNumber: lot.lot_number, qcName: lot.qc_name, expiryDate: lot.expiry_date, status: lot.status } : null,
      level,
      quoted: target ? { mean: round(mean, decimals), sd: round(sd, decimals + 1), cv: mean ? round((sd / Math.abs(mean)) * 100, 2) : null } : null,
      calculated: { n: calc.n, mean: calc.mean === null ? null : round(calc.mean, decimals), sd: calc.sd === null ? null : round(calc.sd, decimals + 1), cv: calc.cv === null ? null : round(calc.cv, 2) },
      bias: bias.biasPct === null ? null : round(bias.biasPct, 2),
      sigma: bias.sigma === null ? null : round(bias.sigma, 2),
      tea: settings.tea_value ? { value: Number(settings.tea_value), unit: settings.tea_unit, mode: settings.tea_mode, note: settings.tea_note } : null,
      rules,
      limits: mean !== null && sd !== null ? { sd1: [round(mean - sd, decimals), round(mean + sd, decimals)], sd2: [round(mean - 2 * sd, decimals), round(mean + 2 * sd, decimals)], sd3: [round(mean - 3 * sd, decimals), round(mean + 3 * sd, decimals)], mean: round(mean, decimals) } : null,
      series
    }, { source: 'database' });
  });

  // ---------- เปรียบเทียบ Level 1 / 2 / 3 บนกราฟเดียวกัน (Z-Score / SDI ตามมาตรฐาน CLSI C24) ----------
  fastify.get('/api/qc/compare-levels', async (request, reply) => {
    const query = request.query || {};
    if (!query.test) return bad(reply, 400, 'ต้องระบุ test');
    const dateErr = validateDateParams(query);
    if (dateErr) return bad(reply, 400, dateErr);
    if (liveLabdb) {
      const live = await labdbCompareLevels(query);
      if (!live) return bad(reply, 404, 'ไม่พบข้อมูล QC ในเงื่อนไขที่เลือก');
      return ok(live, { source: 'labdb' });
    }

    const pool = getPool();
    const analyteRows = await pool.query('SELECT id, code, display_name, uom, decimals FROM analytes WHERE code = ?', [query.test]);
    const analyte = analyteRows[0];
    if (!analyte) return bad(reply, 404, 'ไม่พบ test ที่ระบุ');

    let instrument = null;
    if (query.instrument && query.instrument !== 'All') {
      const instRows = await pool.query('SELECT id, code, name, device_type, facility FROM instruments WHERE code = ?', [query.instrument]);
      instrument = instRows[0] || null;
    }

    const settingRows = await pool.query(
      'SELECT s.westgard, s.tea_mode, s.tea_value, s.tea_unit, s.tea_note FROM analyte_settings s WHERE s.analyte_id = ?',
      [analyte.id]
    );
    const settings = settingRows[0] || {};
    let rules = {};
    try { rules = JSON.parse(settings.westgard || '{}'); } catch { rules = {}; }
    const tea = settings.tea_value ? { value: Number(settings.tea_value), unit: settings.tea_unit, mode: settings.tea_mode, note: settings.tea_note } : null;
    const decimals = Number(analyte.decimals ?? 2);
    const levelLabels = { 1: 'Level 1 (Low)', 2: 'Level 2 (Normal)', 3: 'Level 3 (High)' };

    const levels = [];
    for (const lvl of [1, 2, 3]) {
      const { where, params } = buildFilters({
        instrument: query.instrument,
        facility: query.facility,
        test: query.test,
        level: lvl,
        from: query.from,
        to: query.to
      });
      const rows = await pool.query(`${RESULTS_SELECT} ${where} ORDER BY r.sample_date, r.id`, params);
      if (!rows.length) {
        levels.push({
          level: lvl, label: levelLabels[lvl], lot: null, quoted: null,
          calculated: { n: 0, mean: null, sd: null, cv: null },
          meanZ: null, bias: null, sigma: null, pass: 0, review: 0, out: 0, passRate: null, series: []
        });
        continue;
      }
      if (!instrument && rows[0].instrument_code) {
        instrument = {
          id: rows[0].instrument_id, code: rows[0].instrument_code,
          name: rows[0].instrument_name, deviceType: rows[0].device_type, facility: rows[0].facility
        };
      }
      const lotId = rows[rows.length - 1].lot_id;
      const targetRows = lotId
        ? await pool.query('SELECT * FROM qc_lot_targets WHERE qc_lot_id = ? AND level = ? AND analyte_id = ?', [lotId, lvl, analyte.id])
        : [];
      const target = targetRows[0] || null;
      const mean = target ? Number(target.target_mean) : null;
      const sd = target ? Number(target.target_sd) : null;
      const evaluated = target ? evaluateSeries(rows.map((r) => ({ id: r.id, value: r.result_value })), target, rules) : [];
      const evalById = new Map(evaluated.map((p) => [p.id, p]));

      const series = rows.map((row) => {
        const pt = evalById.get(row.id) || {};
        return {
          id: row.id, level: lvl, sampleDate: row.sample_date, lotNumber: row.control_lot || row.lot_number || '',
          value: round(Number(row.result_value), decimals),
          referenceRange: row.reference_range || '',
          z: pt.z === undefined || pt.z === null ? (row.z_score !== null ? round(Number(row.z_score), 3) : null) : round(pt.z, 3),
          flags: pt.flags || safeParse(row.rule_flags, []),
          reject: row.interpretation === 'Out' || !!pt.reject,
          warning: row.interpretation === 'Review' || !!pt.warning,
          operatorId: row.operator_id, interpretation: row.interpretation, evalStatus: row.eval_status,
          comment: row.comment || ''
        };
      });
      const calc = calcStats(series.map((s) => s.value));
      const bias = calcBiasSigma(calc, { targetMean: mean, teaValue: settings.tea_value, teaUnit: settings.tea_unit });
      const zVals = series.map((s) => s.z).filter((z) => z !== null && Number.isFinite(z));
      const meanZ = zVals.length ? round(zVals.reduce((s, v) => s + v, 0) / zVals.length, 2) : null;
      const pass = series.filter((s) => s.interpretation === 'Pass').length;
      const review = series.filter((s) => s.interpretation === 'Review').length;
      const out = series.filter((s) => s.interpretation === 'Out').length;

      levels.push({
        level: lvl, label: levelLabels[lvl],
        lot: rows[0].lot_number ? { lotNumber: rows[0].lot_number, qcName: rows[0].qc_name } : null,
        quoted: target && mean !== null && sd !== null
          ? { mean: round(mean, decimals), sd: round(sd, decimals + 1), cv: mean ? round((sd / Math.abs(mean)) * 100, 2) : null }
          : null,
        calculated: {
          n: calc.n,
          mean: calc.mean === null ? null : round(calc.mean, decimals),
          sd: calc.sd === null ? null : round(calc.sd, decimals + 1),
          cv: calc.cv === null ? null : round(calc.cv, 2)
        },
        meanZ,
        bias: bias.biasPct === null ? null : round(bias.biasPct, 2),
        sigma: bias.sigma === null ? null : round(bias.sigma, 2),
        pass, review, out,
        passRate: series.length ? round((pass / series.length) * 100, 1) : null,
        series
      });
    }

    if (levels.every((l) => !l.series.length)) return bad(reply, 404, 'ไม่พบข้อมูล QC ในเงื่อนไขที่เลือก');
    const crossLevelAlerts = evaluateCrossLevelRuns(levels, rules);
    return ok({
      instrument,
      analyte: { id: analyte.id, code: analyte.code, name: analyte.display_name, uom: analyte.uom, decimals },
      tea, rules, crossLevelAlerts, levels
    }, { source: 'database' });
  });

  // ---------- accept/reject + comment ----------
  fastify.post('/api/qc/review', async (request, reply) => {
    if (!canWrite(request.user)) return bad(reply, 403, 'สิทธิ์ไม่เพียงพอ (viewer ดูได้อย่างเดียว)');
    if (liveLabdb) return bad(reply, 400, 'โหมด labdb เป็นแบบอ่านอย่างเดียว ไม่รองรับการบันทึกผล review');
    const { id, evalStatus, comment } = request.body || {};
    const rowId = positiveInt(id);
    if (!rowId || !['accepted', 'rejected'].includes(evalStatus)) {
      return bad(reply, 400, 'ต้องระบุ id และ evalStatus เป็น accepted/rejected');
    }
    const res = await getPool().query(
      `UPDATE qc_results SET eval_status = ?, interpretation = ?, comment = ?, reviewed_by = ?, reviewed_at = NOW()
       WHERE id = ?`,
      [evalStatus, evalStatus === 'accepted' ? 'Pass' : 'Out', comment ?? null, request.user.id, rowId]);
    if (!res.affectedRows) return bad(reply, 404, 'ไม่พบรายการผล QC ที่ระบุ');
    return ok({ id: rowId, evalStatus });
  });

  // ---------- ประเมิน Westgard ใหม่ ----------
  fastify.post('/api/qc/reeval', async (request, reply) => {
    if (!canWrite(request.user)) return bad(reply, 403, 'สิทธิ์ไม่เพียงพอ');
    if (liveLabdb) return bad(reply, 400, 'โหมด labdb เป็นแบบอ่านอย่างเดียว ไม่รองรับการประเมินใหม่');
    const body = request.body || {};
    const dateErr = validateDateParams(body);
    if (dateErr) return bad(reply, 400, dateErr);
    const pool = getPool();
    const { where, params } = buildFilters(body);
    const groups = await pool.query(
      `SELECT DISTINCT r.instrument_id, r.qc_lot_id, r.level, r.analyte_id
       FROM qc_results r
       JOIN analytes a ON a.id = r.analyte_id
       LEFT JOIN instruments i ON i.id = r.instrument_id
       LEFT JOIN qc_lots l ON l.id = r.qc_lot_id ${where}`, params);
    let count = 0;
    for (const g of groups) {
      if (!g.instrument_id || !g.qc_lot_id || !g.level) continue;
      // ประเมินใหม่ทั้งกลุ่ม (ไม่จำกัดช่วงวันที่ — เพราะ rule หลายจุดมองย้อนหลัง)
      await reevaluateGroup(pool, { instrumentId: g.instrument_id, lotId: g.qc_lot_id, level: g.level, analyteId: g.analyte_id });
      count++;
    }
    return ok({ groups: count });
  });
}

function mapResultRow(row) {
  return {
    id: row.id, sampleDate: row.sample_date, operatorId: row.operator_id, sampleType: row.sample_type,
    stripLot: row.strip_lot, controlLot: row.control_lot, facility: row.facility,
    level: row.level, test: row.analyte_code, testName: row.analyte_name,
    result: row.result_value === null ? null : Number(row.result_value),
    range: row.reference_range, uom: row.uom,
    interpretation: row.interpretation, evalStatus: row.eval_status,
    ruleFlags: safeParse(row.rule_flags, []), zScore: row.z_score === null ? null : Number(row.z_score),
    comment: row.comment, reviewedAt: row.reviewed_at, reviewer: row.reviewer_name,
    deviceType: row.device_type, deviceId: row.device_id,
    instrumentCode: row.instrument_code, instrumentName: row.instrument_name,
    lotNumber: row.lot_number, qcName: row.qc_name
  };
}

function round(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function safeParse(text, fallback) {
  try { return JSON.parse(text || '') ?? fallback; } catch { return fallback; }
}

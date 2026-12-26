import { getPool, getLabdbPool } from '../db/pool.js';
import { calcStats, calcBiasSigma } from './stats.service.js';
import { evaluateSeries, evaluateCrossLevelRuns } from './westgard.service.js';
import { WESTGARD_DEFAULT } from './clia2024.js';

const VIEW = 'qc_report_ro.v_qc_result';
const round = (value, decimals) => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

// จับคู่ชื่อ test จาก ABL90 (เช่น pH(T), K+, Ca++) ให้ตรงกับ analytes.code ใน bloodgas_qc
const LABDB_TO_ANALYTE_CODE = {
  'ph(t)': 'pH', ph: 'pH',
  'pco2(t)': 'pCO2', pco2: 'pCO2',
  'po2(t)': 'pO2', po2: 'pO2',
  hct: 'Hct',
  'na+': 'Na', na: 'Na',
  'k+': 'K', k: 'K',
  'cl-': 'Cl', cl: 'Cl',
  'ca++': 'iCa', 'ca2+': 'iCa', ica: 'iCa',
  glu: 'Glu', glucose: 'Glu',
  lac: 'Lac', lactate: 'Lac'
};

export function normalizeAnalyteCode(testName) {
  const raw = String(testName || '').trim();
  return LABDB_TO_ANALYTE_CODE[raw.toLowerCase()] || raw;
}

export function parseLevelNumber(level) {
  if (level === undefined || level === null || level === '') return null;
  const direct = Number(level);
  if (Number.isInteger(direct) && direct >= 1 && direct <= 3) return direct;
  const m = String(level).match(/([1-3])/);
  return m ? Number(m[1]) : null;
}

function levelFilterValues(level) {
  const n = parseLevelNumber(level);
  if (!n) return [String(level).trim()];
  return [String(n), `Level ${n}`, `L${n}`];
}

function safeParseJson(text, fallback) {
  try { return text ? JSON.parse(text) : fallback; } catch { return fallback; }
}

function targetFromRefRange(refLow, refHigh) {
  if (refLow === null || refLow === undefined || refHigh === null || refHigh === undefined) return null;
  const low = Number(refLow);
  const high = Number(refHigh);
  if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low) return null;
  // ช่วงอ้างอิงจากเครื่อง QC (Low–High) แปลงเป็น Mean และประมาณ SD จาก ±2SD
  return {
    target_mean: (low + high) / 2,
    target_sd: (high - low) / 4,
    low_limit: low,
    high_limit: high,
    source: 'analyzer_ref'
  };
}

async function resolveAppTargetAndSettings({ testName, lotCandidates = [], level }) {
  const code = normalizeAnalyteCode(testName);
  const appPool = getPool();
  const analyteRows = await appPool.query(
    `SELECT a.id, a.code, a.decimals, s.tea_mode, s.tea_value, s.tea_unit, s.tea_note, s.westgard
     FROM analytes a
     LEFT JOIN analyte_settings s ON s.analyte_id = a.id
     WHERE a.code = ? LIMIT 1`,
    [code]
  );
  const analyte = analyteRows[0] || null;
  const rules = analyte ? safeParseJson(analyte.westgard, WESTGARD_DEFAULT) : WESTGARD_DEFAULT;
  const tea = analyte && analyte.tea_value !== null && analyte.tea_value !== undefined
    ? { value: Number(analyte.tea_value), unit: analyte.tea_unit, mode: analyte.tea_mode, note: analyte.tea_note }
    : null;

  let target = null;
  const levelNum = parseLevelNumber(level);
  const lots = [...new Set(lotCandidates.map((x) => String(x || '').trim()).filter(Boolean))];
  if (analyte && Number.isInteger(levelNum) && levelNum > 0 && lots.length) {
    const placeholders = lots.map(() => '?').join(',');
    const targetRows = await appPool.query(
      `SELECT t.target_mean, t.target_sd, t.low_limit, t.high_limit, t.source,
              l.lot_number, l.qc_name, l.expiry_date, l.status
       FROM qc_lot_targets t
       JOIN qc_lots l ON l.id = t.qc_lot_id
       WHERE t.analyte_id = ? AND t.level = ? AND (l.lot_number IN (${placeholders}) OR l.qc_name IN (${placeholders}))
       LIMIT 1`,
      [analyte.id, levelNum, ...lots, ...lots]
    );
    if (targetRows[0]) target = targetRows[0];
  }
  return { analyte, target, rules, tea };
}

function clean(value) {
  if (value === undefined || value === null) return '';
  const s = String(value).trim();
  return s === 'All' ? '' : s;
}

function filters(query = {}, alias = 'v') {
  const where = [];
  const params = [];
  const add = (sql, ...values) => { where.push(sql); params.push(...values); };
  const instrument = clean(query.instrument || query.device);
  const facility = clean(query.facility);
  const lot = clean(query.lot);
  const test = clean(query.test || query.analyte);
  const status = clean(query.status);
  const level = clean(query.level);
  const search = clean(query.search);
  const date = clean(query.date);
  const from = clean(query.from);
  const to = clean(query.to);

  if (instrument) add(`${alias}.device_code = ?`, instrument);
  if (facility) add(`${alias}.facility_location = ?`, facility);
  if (lot) add(`(${alias}.control_lot = ? OR ${alias}.lot_number = ?)`, lot, lot);
  if (test) add(`${alias}.test_name = ?`, test);
  if (status) add(`${alias}.status = ?`, status);
  if (level) {
    const vals = levelFilterValues(level);
    add(`${alias}.control_level IN (${vals.map(() => '?').join(',')})`, ...vals);
  }
  if (search) {
    const like = `%${search}%`;
    add(`(${alias}.test_name LIKE ? OR ${alias}.device_code LIKE ? OR ${alias}.control_lot LIKE ? OR ${alias}.lot_number LIKE ? OR ${alias}.facility_location LIKE ? OR ${alias}.operator_id LIKE ? OR ${alias}.comments LIKE ?)`,
      like, like, like, like, like, like, like);
  }
  if (date) {
    add(`${alias}.sample_datetime >= ?`, `${date} 00:00:00`);
    add(`${alias}.sample_datetime < DATE_ADD(?, INTERVAL 1 DAY)`, date);
  }
  if (from) add(`${alias}.sample_datetime >= ?`, `${from} 00:00:00`);
  if (to) add(`${alias}.sample_datetime < DATE_ADD(?, INTERVAL 1 DAY)`, to);
  return { where: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

function mapRow(r) {
  const levelNum = parseLevelNumber(r.control_level);
  return {
    id: Number(r.id), sampleDate: r.sample_datetime, operatorId: r.operator_id, sampleType: r.sample_type,
    stripLot: r.strip_lot || '-', controlLot: r.control_lot, controlLevel: r.control_level,
    level: levelNum ?? r.control_level, facility: r.facility_location, parameterGroup: r.parameter_group,
    measurementType: r.measurement_type, test: r.test_name, testName: r.test_name,
    result: r.result_value === null ? r.result_text : Number(r.result_value), resultText: r.result_text,
    range: r.ref_range_text || '-', refLow: r.ref_low === null ? null : Number(r.ref_low), refHigh: r.ref_high === null ? null : Number(r.ref_high),
    uom: r.unit || '', interpretation: r.status,
    evalStatus: r.status === 'Out' ? 'rejected' : r.status === 'Review' ? 'pending' : 'accepted',
    comment: r.comments || '', comments: r.comments || '', deviceType: r.device_model || '', deviceId: r.device_code,
    instrumentCode: r.device_code, instrumentName: r.device_name, lotNumber: r.lot_number, qcName: r.lot_number,
    ruleFlags: [], zScore: null
  };
}

export async function labdbResults(query = {}) {
  const pool = getLabdbPool();
  const { where, params } = filters(query);
  const rows = await pool.query(`SELECT * FROM ${VIEW} v ${where} ORDER BY v.sample_datetime DESC, v.id ASC LIMIT 5000`, params);
  const [meta] = await pool.query(`
    SELECT COUNT(*) total, SUM(v.status='Pass') pass, SUM(v.status='Review') review, SUM(v.status='Out') outc,
           COUNT(DISTINCT v.device_code) active_devices, MIN(DATE(v.sample_datetime)) first_date,
           MAX(DATE(v.sample_datetime)) last_date
    FROM ${VIEW} v ${where}`, params);
  const total = Number(meta?.total || 0); const pass = Number(meta?.pass || 0);
  return { rows: rows.map(mapRow), meta: { total, pass, review: Number(meta?.review || 0), out: Number(meta?.outc || 0),
    passRate: total ? Math.round(pass * 1000 / total) / 10 : null, activeDevices: Number(meta?.active_devices || 0),
    firstDate: meta?.first_date || null, lastDate: meta?.last_date || null, source: 'labdb' } };
}

export async function labdbSummary(query = {}) {
  const pool = getLabdbPool();
  const { where, params } = filters(query);
  const statsWhere = `${where ? `${where} AND` : 'WHERE'} v.measurement_type IN ('M','C')`;
  const rows = await pool.query(`
    SELECT v.test_name test, v.parameter_group, v.unit uom, v.control_level level,
           COALESCE(NULLIF(v.control_lot, ''), v.lot_number) lot_number,
           MAX(v.lot_number) raw_lot_number,
           AVG(v.ref_low) avg_ref_low, AVG(v.ref_high) avg_ref_high,
           COUNT(*) total, SUM(v.status='Pass') pass, SUM(v.status='Review') review, SUM(v.status='Out') outc,
           ROUND(SUM(v.status='Pass')*100.0/COUNT(*),1) pass_rate,
           ROUND(AVG(v.result_value),3) calc_mean, ROUND(STDDEV_SAMP(v.result_value),3) calc_sd,
           MIN(DATE(v.sample_datetime)) first_date, MAX(DATE(v.sample_datetime)) last_date
    FROM ${VIEW} v ${statsWhere}
    GROUP BY v.test_name, v.parameter_group, v.unit, v.control_level, COALESCE(NULLIF(v.control_lot, ''), v.lot_number)
    ORDER BY FIELD(v.parameter_group,'Blood Gas','Electrolytes','Metabolites','Oximetry','Calculated','General'), v.test_name, CAST(v.control_level AS UNSIGNED), lot_number`, params);
  return Promise.all(rows.map(async (r) => {
    const total = Number(r.total);
    const { analyte, target: appTarget, tea } = await resolveAppTargetAndSettings({
      testName: r.test,
      lotCandidates: [r.lot_number, r.raw_lot_number],
      level: r.level
    });
    const decimals = Number(analyte?.decimals ?? 3);
    const mean = r.calc_mean === null ? null : round(Number(r.calc_mean), decimals);
    const sd = r.calc_sd === null ? null : round(Number(r.calc_sd), decimals + 1);
    const cv = mean && sd !== null ? Number((sd / Math.abs(mean) * 100).toFixed(2)) : null;

    const target = appTarget || targetFromRefRange(r.avg_ref_low, r.avg_ref_high);
    const qMean = target ? round(Number(target.target_mean), decimals) : null;
    const qSd = target ? round(Number(target.target_sd), decimals + 1) : null;
    const qCv = qMean && qSd !== null ? round((qSd / Math.abs(qMean)) * 100, 2) : null;
    const biasCalc = calcBiasSigma(
      { n: total, mean, sd, cv },
      { targetMean: qMean, teaValue: tea?.value, teaUnit: tea?.unit }
    );

    return {
      analyteId: analyte?.id ?? null, test: r.test, testName: r.test, uom: r.uom || '', decimals,
      total, pass: Number(r.pass || 0), review: Number(r.review || 0), out: Number(r.outc || 0),
      passRate: r.pass_rate === null ? null : Number(r.pass_rate),
      quoted: { mean: qMean, sd: qSd, cv: qCv },
      calculated: { n: total, mean, sd, cv },
      bias: biasCalc.biasPct === null ? null : round(biasCalc.biasPct, 2),
      tea,
      sigma: biasCalc.sigma === null ? null : round(biasCalc.sigma, 2),
      level: parseLevelNumber(r.level) ?? r.level, lotNumber: r.lot_number,
      parameterGroup: r.parameter_group, dateSpan: { from: r.first_date, to: r.last_date },
      quotedContext: target ? { source: target.source || 'quoted' } : null
    };
  }));
}

export async function labdbOptions() {
  const pool = getLabdbPool();
  const [instruments, lots, tests, facilities] = await Promise.all([
    pool.query(`SELECT DISTINCT device_code code, device_name name, device_model device_type, facility_location facility FROM ${VIEW} ORDER BY device_code`),
    pool.query(`SELECT DISTINCT COALESCE(NULLIF(control_lot, ''), lot_number) AS lot_number,
                       lot_number AS raw_lot_number, control_lot AS qc_name, control_level AS level
                FROM ${VIEW}
                ORDER BY CAST(control_level AS UNSIGNED), control_lot, lot_number`),
    pool.query(`SELECT DISTINCT test_name code, test_name display_name, unit uom FROM ${VIEW} WHERE measurement_type IN ('M','C') ORDER BY parameter_group, test_name`),
    pool.query(`SELECT DISTINCT facility_location facility FROM ${VIEW} ORDER BY facility_location`)
  ]);
  const levels = [...new Set(lots.map((x) => parseLevelNumber(x.level) ?? x.level).filter((v) => v !== null && v !== undefined && v !== ''))]
    .sort((a, b) => Number(a) - Number(b) || String(a).localeCompare(String(b)));
  return { instruments, lots, tests, materials: [], facilities: facilities.map((x) => x.facility).filter(Boolean), levels, statuses: ['Pass', 'Review', 'Out'] };
}

export async function labdbDetail(query = {}) {
  const pool = getLabdbPool();
  const { where, params } = filters({ ...query, instrument: query.instrument, test: query.test });
  const rows = await pool.query(`SELECT * FROM ${VIEW} v ${where} ORDER BY v.sample_datetime, v.id`, params);
  if (!rows.length) return null;
  const first = rows[0];

  const { analyte, target: appTarget, rules, tea } = await resolveAppTargetAndSettings({
    testName: first.test_name,
    lotCandidates: [first.control_lot, first.lot_number],
    level: first.control_level
  });
  const decimals = Number(analyte?.decimals ?? 3);

  // ใช้ค่าเป้าหมายจาก bloodgas_qc ก่อน ถ้าไม่มีให้ใช้ช่วงอ้างอิงจากเครื่อง (ref_low–ref_high)
  const refRow = rows.find((r) => r.ref_low !== null && r.ref_high !== null && Number(r.ref_high) > Number(r.ref_low));
  const target = appTarget || (refRow ? targetFromRefRange(refRow.ref_low, refRow.ref_high) : null);

  const values = rows
    .filter((r) => r.result_value !== null && r.result_value !== undefined && r.result_value !== '')
    .map((r) => Number(r.result_value))
    .filter(Number.isFinite);
  const calc = calcStats(values);
  const qMean = target ? Number(target.target_mean) : null;
  const qSd = target ? Number(target.target_sd) : null;
  const biasCalc = calcBiasSigma(calc, { targetMean: qMean, teaValue: tea?.value, teaUnit: tea?.unit });

  const evaluated = target
    ? evaluateSeries(
        rows.map((r) => ({ id: Number(r.id), value: r.result_value === null ? null : Number(r.result_value) })),
        target,
        rules
      )
    : [];
  const evalById = new Map(evaluated.map((p) => [p.id, p]));

  return {
    instrument: { code: first.device_code, name: first.device_name, deviceType: first.device_model, facility: first.facility_location },
    analyte: { id: analyte?.id ?? null, code: first.test_name, name: first.test_name, uom: first.unit || '', referenceRange: first.ref_range_text || '', decimals },
    lot: {
      lotNumber: appTarget?.lot_number || first.lot_number,
      qcName: appTarget?.qc_name || first.control_lot || first.lot_number,
      expiryDate: appTarget?.expiry_date || null,
      status: appTarget?.status || null
    },
    level: parseLevelNumber(first.control_level) ?? first.control_level,
    quoted: target && qMean !== null && qSd !== null
      ? { mean: round(qMean, decimals), sd: round(qSd, decimals + 1), cv: qMean ? round((qSd / Math.abs(qMean)) * 100, 2) : null, source: target.source || 'quoted' }
      : null,
    calculated: {
      n: calc.n,
      mean: calc.mean === null ? null : round(calc.mean, decimals),
      sd: calc.sd === null ? null : round(calc.sd, decimals + 1),
      cv: calc.cv === null ? null : round(calc.cv, 2)
    },
    bias: biasCalc.biasPct === null ? null : round(biasCalc.biasPct, 2),
    sigma: biasCalc.sigma === null ? null : round(biasCalc.sigma, 2),
    tea,
    rules,
    limits: qMean !== null && qSd !== null && qSd > 0
      ? {
          mean: round(qMean, decimals),
          sd1: [round(qMean - qSd, decimals), round(qMean + qSd, decimals)],
          sd2: [round(qMean - 2 * qSd, decimals), round(qMean + 2 * qSd, decimals)],
          sd3: [round(qMean - 3 * qSd, decimals), round(qMean + 3 * qSd, decimals)]
        }
      : null,
    series: rows.map((r) => {
      const id = Number(r.id);
      const pt = evalById.get(id) || {};
      return {
        id,
        sampleDate: r.sample_datetime,
        lotNumber: r.control_lot || r.lot_number || '',
        value: r.result_value === null ? null : Number(r.result_value),
        resultText: r.result_text || '',
        referenceRange: r.ref_range_text || '',
        z: pt.z === undefined || pt.z === null ? null : round(pt.z, 3),
        flags: pt.flags || [],
        reject: r.status === 'Out' || !!pt.reject,
        warning: r.status === 'Review' || !!pt.warning,
        operatorId: r.operator_id,
        interpretation: r.status,
        evalStatus: r.status === 'Out' ? 'rejected' : r.status === 'Review' ? 'pending' : 'accepted',
        comment: r.comments || ''
      };
    })
  };
}

/** เปรียบเทียบ Level 1, 2, 3 สำหรับ parameter เดียวกัน (แสดงร่วมกันบนกราฟ Z-Score / SDI เดียวกันตามมาตรฐาน CLSI C24) */
export async function labdbCompareLevels(query = {}) {
  const pool = getLabdbPool();
  const { where, params } = filters({
    instrument: query.instrument,
    facility: query.facility,
    test: query.test,
    from: query.from,
    to: query.to
  });
  const rows = await pool.query(`SELECT * FROM ${VIEW} v ${where} ORDER BY v.sample_datetime, v.id`, params);
  if (!rows.length) return null;

  const first = rows[0];
  const byLevel = new Map([['1', []], ['2', []], ['3', []]]);
  for (const r of rows) {
    const lvl = parseLevelNumber(r.control_level);
    if (lvl && byLevel.has(String(lvl))) byLevel.get(String(lvl)).push(r);
  }

  const levelLabels = { 1: 'Level 1 (Low)', 2: 'Level 2 (Normal)', 3: 'Level 3 (High)' };
  const levels = [];
  let sharedDecimals = 3;
  let sharedTea = null;
  let sharedRules = WESTGARD_DEFAULT;

  for (const lvl of [1, 2, 3]) {
    const lRows = byLevel.get(String(lvl)) || [];
    if (!lRows.length) {
      levels.push({
        level: lvl,
        label: levelLabels[lvl],
        lot: null,
        quoted: null,
        calculated: { n: 0, mean: null, sd: null, cv: null },
        meanZ: null,
        bias: null,
        sigma: null,
        pass: 0,
        review: 0,
        out: 0,
        passRate: null,
        series: []
      });
      continue;
    }

    const rep = lRows[0];
    const { analyte, target: appTarget, rules, tea } = await resolveAppTargetAndSettings({
      testName: rep.test_name,
      lotCandidates: [rep.control_lot, rep.lot_number],
      level: lvl
    });
    const decimals = Number(analyte?.decimals ?? 3);
    sharedDecimals = decimals;
    if (tea) sharedTea = tea;
    if (rules) sharedRules = rules;

    const refRow = lRows.find((r) => r.ref_low !== null && r.ref_high !== null && Number(r.ref_high) > Number(r.ref_low));
    const target = appTarget || (refRow ? targetFromRefRange(refRow.ref_low, refRow.ref_high) : null);

    const values = lRows
      .filter((r) => r.result_value !== null && r.result_value !== undefined && r.result_value !== '')
      .map((r) => Number(r.result_value))
      .filter(Number.isFinite);
    const calc = calcStats(values);
    const qMean = target ? Number(target.target_mean) : null;
    const qSd = target ? Number(target.target_sd) : null;
    const biasCalc = calcBiasSigma(calc, { targetMean: qMean, teaValue: tea?.value, teaUnit: tea?.unit });

    const evaluated = target
      ? evaluateSeries(
          lRows.map((r) => ({ id: Number(r.id), value: r.result_value === null ? null : Number(r.result_value) })),
          target,
          rules
        )
      : [];
    const evalById = new Map(evaluated.map((p) => [p.id, p]));

    const series = lRows.map((r) => {
      const id = Number(r.id);
      const pt = evalById.get(id) || {};
      return {
        id,
        level: lvl,
        sampleDate: r.sample_datetime,
        lotNumber: r.control_lot || r.lot_number || '',
        value: r.result_value === null ? null : Number(r.result_value),
        resultText: r.result_text || '',
        referenceRange: r.ref_range_text || '',
        z: pt.z === undefined || pt.z === null ? null : round(pt.z, 3),
        flags: pt.flags || [],
        reject: r.status === 'Out' || !!pt.reject,
        warning: r.status === 'Review' || !!pt.warning,
        operatorId: r.operator_id,
        interpretation: r.status,
        evalStatus: r.status === 'Out' ? 'rejected' : r.status === 'Review' ? 'pending' : 'accepted',
        comment: r.comments || ''
      };
    });

    const zVals = series.map((s) => s.z).filter((z) => z !== null && Number.isFinite(z));
    const meanZ = zVals.length ? round(zVals.reduce((s, v) => s + v, 0) / zVals.length, 2) : null;
    const pass = series.filter((s) => s.interpretation === 'Pass').length;
    const review = series.filter((s) => s.interpretation === 'Review').length;
    const out = series.filter((s) => s.interpretation === 'Out').length;

    levels.push({
      level: lvl,
      label: levelLabels[lvl],
      lot: {
        lotNumber: appTarget?.lot_number || rep.lot_number,
        qcName: appTarget?.qc_name || rep.control_lot || rep.lot_number
      },
      quoted: target && qMean !== null && qSd !== null
        ? { mean: round(qMean, decimals), sd: round(qSd, decimals + 1), cv: qMean ? round((qSd / Math.abs(qMean)) * 100, 2) : null, source: target.source || 'quoted' }
        : null,
      calculated: {
        n: calc.n,
        mean: calc.mean === null ? null : round(calc.mean, decimals),
        sd: calc.sd === null ? null : round(calc.sd, decimals + 1),
        cv: calc.cv === null ? null : round(calc.cv, 2)
      },
      meanZ,
      bias: biasCalc.biasPct === null ? null : round(biasCalc.biasPct, 2),
      sigma: biasCalc.sigma === null ? null : round(biasCalc.sigma, 2),
      pass,
      review,
      out,
      passRate: series.length ? round((pass / series.length) * 100, 1) : null,
      series
    });
  }

  const crossLevelAlerts = evaluateCrossLevelRuns(levels, sharedRules);

  return {
    instrument: { code: first.device_code, name: first.device_name, deviceType: first.device_model, facility: first.facility_location },
    analyte: { code: first.test_name, name: first.test_name, uom: first.unit || '', decimals: sharedDecimals },
    tea: sharedTea,
    rules: sharedRules,
    crossLevelAlerts,
    levels
  };
}

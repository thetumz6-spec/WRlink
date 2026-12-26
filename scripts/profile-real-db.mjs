// Read-only profile of labdb (real QC data) — validates the 5 supplied SQL statements
import mariadb from 'mariadb';
import fs from 'node:fs';
import { labdbConfig } from './labdb.config.mjs';

const conn = await mariadb.createConnection(labdbConfig());

const out = [];
const ser = (x) => JSON.stringify(x, (_k, v) => typeof v === 'bigint' ? Number(v) : v, 2);
const log = (...a) => { const s = a.map((x) => typeof x === 'string' ? x : ser(x)).join(' '); out.push(s); console.log(s); };
async function q(title, sql, params = []) {
  try {
    const rows = await conn.query(sql, params);
    log(`\n### ${title}\n${ser(rows)}`);
    return rows;
  } catch (e) { log(`\n### ${title}\nERROR ${e.code}: ${e.message}`); return []; }
}

try {
  await q('SESSION TIME', 'SELECT NOW() AS now_server, @@global.time_zone AS gtz, @@session.time_zone AS stz, UTC_TIMESTAMP() AS utc');

  const tables = await conn.query(
    `SELECT TABLE_NAME, TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA='labdb' ORDER BY TABLE_NAME`);
  log('\n### labdb TABLES\n' + ser(tables));

  // ---------- supplied SQL 1.1 ----------
  await q('SQL 1.1 KPI cards (2026-12-01..03)', `
    SELECT COUNT(r.qc_detail_id) AS total_results,
      IFNULL(ROUND(SUM(CASE WHEN r.status='Pass' THEN 1 ELSE 0 END)*100.0/NULLIF(COUNT(r.qc_detail_id),0),1),0) AS pass_rate,
      SUM(CASE WHEN r.status='Review' THEN 1 ELSE 0 END) AS needs_review,
      COUNT(DISTINCT t.device_code) AS active_devices
    FROM qc_results r
    INNER JOIN qc_transmissions t ON r.qc_trans_id=t.qc_trans_id
    INNER JOIN devices_master d ON t.device_code=d.device_code
    WHERE t.sample_datetime BETWEEN '2026-12-01 00:00:00' AND '2026-12-03 23:59:59'`);

  // ---------- supplied SQL 1.2 ----------
  const list = await q('SQL 1.2 Results list (first 12)', `
    SELECT DATE_FORMAT(t.sample_datetime,'%d/%m/%Y %H:%i') AS sample_date_time, t.operator_id, t.sample_type,
      IF(t.sensor_lot='','-',t.sensor_lot) AS strip_lot, t.control_lot, t.control_level, d.facility_location,
      r.test_name AS test, r.parameter_group, r.result_text AS result, r.unit,
      IF(r.ref_range_text='','-',r.ref_range_text) AS reference_range, r.status, r.comments AS nte_comments
    FROM qc_results r
    INNER JOIN qc_transmissions t ON r.qc_trans_id=t.qc_trans_id
    INNER JOIN devices_master d ON t.device_code=d.device_code
    WHERE t.sample_datetime BETWEEN '2026-12-01 00:00:00' AND '2026-12-03 23:59:59'
    ORDER BY t.sample_datetime DESC, r.qc_detail_id ASC LIMIT 12`);

  // ---------- supplied SQL 2.1 ----------
  await q('SQL 2.1 Summary by test', `
    SELECT r.test_name AS test, r.parameter_group, r.unit,
      COUNT(r.qc_detail_id) AS total,
      SUM(CASE WHEN r.status='Pass' THEN 1 ELSE 0 END) AS pass_count,
      SUM(CASE WHEN r.status='Review' THEN 1 ELSE 0 END) AS review_count,
      ROUND(SUM(CASE WHEN r.status='Pass' THEN 1 ELSE 0 END)*100.0/COUNT(r.qc_detail_id),1) AS pass_rate,
      ROUND(AVG(r.result_value),3) AS mean_val,
      IFNULL(ROUND(STDDEV_SAMP(r.result_value),3),0.000) AS sd_val
    FROM qc_results r
    INNER JOIN qc_transmissions t ON r.qc_trans_id=t.qc_trans_id
    INNER JOIN devices_master d ON t.device_code=d.device_code
    WHERE t.sample_datetime BETWEEN '2026-12-01 00:00:00' AND '2026-12-03 23:59:59'
      AND r.measurement_type IN ('M','C')
    GROUP BY r.test_name, r.parameter_group, r.unit
    ORDER BY FIELD(r.parameter_group,'Blood Gas','Electrolytes','Metabolites','Oximetry','Calculated','General'),
      FIELD(r.test_name,'pH','pCO2','pO2','pH(T)','pCO2(T)','pO2(T)','K+','Na+','Ca++','Cl-','Glu','Lac','tHb','sO2','Hct','HCO3-','ABE')`);

  // ---------- supplied SQL 3 ----------
  await q('SQL 3a Facility dropdown', `SELECT DISTINCT facility_location, device_code, device_name FROM devices_master WHERE is_active=1 ORDER BY facility_location ASC`);
  await q('SQL 3b Test dropdown', `SELECT DISTINCT test_name, parameter_group FROM qc_results ORDER BY parameter_group, test_name ASC`);

  // ---------- data quality ----------
  await q('Date range / distinct', `SELECT MIN(sample_datetime) AS min_dt, MAX(sample_datetime) AS max_dt, COUNT(*) AS n FROM qc_transmissions`);
  await q('Transmission duplicates by raw_message_id', `
    SELECT raw_message_id, COUNT(*) AS n, MIN(sample_datetime) AS dt, MIN(control_level) AS lvl, MIN(control_lot) AS lot
    FROM qc_transmissions GROUP BY raw_message_id HAVING n>1 ORDER BY n DESC`);
  await q('Distinct device / level / lot', `
    SELECT device_code, control_level, control_lot, COUNT(*) AS n, MIN(sample_datetime) AS first_dt, MAX(sample_datetime) AS last_dt
    FROM qc_transmissions GROUP BY device_code, control_level, control_lot ORDER BY control_level, control_lot`);
  await q('Status distribution', `SELECT status, COUNT(*) AS n FROM qc_results GROUP BY status`);
  await q('Measurement type / group', `SELECT parameter_group, measurement_type, COUNT(*) AS n, SUM(result_value IS NULL) AS null_values FROM qc_results GROUP BY parameter_group, measurement_type ORDER BY n DESC`);
  await q('Orphan results (no transmission)', `SELECT COUNT(*) AS n FROM qc_results r LEFT JOIN qc_transmissions t ON r.qc_trans_id=t.qc_trans_id WHERE t.qc_trans_id IS NULL`);
  await q('Transmissions without device_master', `SELECT t.device_code, COUNT(*) AS n FROM qc_transmissions t LEFT JOIN devices_master d ON t.device_code=d.device_code WHERE d.device_code IS NULL GROUP BY t.device_code`);
  await q('Rows per transmission', `SELECT t.qc_trans_id, t.sample_datetime, t.control_level, t.control_lot, t.overall_status, COUNT(r.qc_detail_id) AS details FROM qc_transmissions t LEFT JOIN qc_results r ON r.qc_trans_id=t.qc_trans_id GROUP BY t.qc_trans_id ORDER BY t.qc_trans_id DESC`);
  await q('Review rows sample', `SELECT r.qc_detail_id, r.qc_trans_id, r.test_name, r.result_text, r.ref_range_text, r.status, r.comments FROM qc_results r WHERE r.status='Review' LIMIT 20`);
  await q('Non-numeric result_text', `SELECT qc_detail_id, test_name, result_text, result_value FROM qc_results WHERE result_value IS NULL LIMIT 20`);

  // ---------- user privileges ----------
  await q('Grants for current user', `SHOW GRANTS FOR CURRENT_USER()`);
} catch (e) {
  log('FATAL', e.code || '', e.message);
} finally {
  await conn.end().catch(() => {});
}

fs.writeFileSync('profile-real-db.json', JSON.stringify(out, null, 2), 'utf8');
console.log('\nSaved to profile-real-db.json');

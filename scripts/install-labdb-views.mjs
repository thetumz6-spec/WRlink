// Install read-only reporting views on the real labdb server.
// This creates only schema/views; it does not insert, update, or delete QC source rows.
import mariadb from 'mariadb';
import { labdbConfig } from './labdb.config.mjs';

const cfg = labdbConfig();
const admin = await mariadb.createConnection(cfg);
const schema = 'qc_report_ro';

try {
  await admin.query(`CREATE DATABASE IF NOT EXISTS \`${schema}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await admin.query(`
    CREATE OR REPLACE VIEW \`${schema}\`.v_qc_transmission AS
    SELECT t.*
    FROM labdb.qc_transmissions t
    JOIN (
      SELECT
        COALESCE(NULLIF(raw_message_id, ''),
                 CONCAT_WS('|', device_code, sample_datetime, control_lot, control_level, overall_status)) AS msg_key,
        MAX(qc_trans_id) AS keep_id
      FROM labdb.qc_transmissions
      GROUP BY msg_key
    ) k ON k.keep_id = t.qc_trans_id
  `);
  await admin.query(`
    CREATE OR REPLACE VIEW \`${schema}\`.v_qc_result AS
    SELECT
      r.qc_detail_id AS id,
      t.qc_trans_id,
      t.sample_datetime,
      DATE(t.sample_datetime) AS sample_date,
      t.device_code,
      COALESCE(NULLIF(d.device_name, ''), t.device_code) AS device_name,
      COALESCE(NULLIF(d.facility_location, ''), 'ไม่ระบุ') AS facility_location,
      d.device_model,
      t.operator_id,
      t.sample_type,
      NULLIF(t.sensor_lot, '') AS strip_lot,
      t.control_lot,
      SUBSTRING_INDEX(t.control_lot, '^', -1) AS lot_number,
      t.control_level,
      r.test_name,
      r.parameter_group,
      r.measurement_type,
      r.result_value,
      r.result_text,
      r.unit,
      r.ref_low,
      r.ref_high,
      r.ref_range_text,
      r.status,
      NULLIF(r.comments, '') AS comments,
      t.overall_status,
      t.raw_message_id
    FROM labdb.qc_results r
    JOIN \`${schema}\`.v_qc_transmission t ON t.qc_trans_id = r.qc_trans_id
    LEFT JOIN labdb.devices_master d ON d.device_code = t.device_code
  `);

  const counts = await admin.query(`
    SELECT
      (SELECT COUNT(*) FROM \`${schema}\`.v_qc_transmission) AS transmissions,
      (SELECT COUNT(*) FROM \`${schema}\`.v_qc_result) AS results,
      (SELECT COUNT(*) FROM \`${schema}\`.v_qc_result WHERE status='Review') AS reviews,
      (SELECT COUNT(DISTINCT device_code) FROM \`${schema}\`.v_qc_result) AS devices
  `);
  const kpi = await admin.query(`
    SELECT COUNT(*) AS total_results,
           ROUND(SUM(status='Pass') * 100.0 / NULLIF(COUNT(*),0), 1) AS pass_rate,
           SUM(status='Review') AS needs_review,
           COUNT(DISTINCT device_code) AS active_devices
    FROM \`${schema}\`.v_qc_result
    WHERE sample_datetime >= '2026-12-01 00:00:00'
      AND sample_datetime < '2026-12-04 00:00:00'
  `);
  console.log(JSON.stringify({ schema, counts: counts[0], kpi: kpi[0] }, (_key, value) => typeof value === 'bigint' ? Number(value) : value, 2));
} finally {
  await admin.end();
}

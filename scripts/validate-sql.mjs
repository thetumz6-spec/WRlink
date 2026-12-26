// Validate supplied SQL vs dedupe-corrected / lot-separated variants
import mariadb from 'mariadb';
import { labdbConfig } from './labdb.config.mjs';
const conn = await mariadb.createConnection(labdbConfig());
const ser = (x) => JSON.stringify(x, (_k, v) => typeof v === 'bigint' ? Number(v) : v, 2);
const q = async (t, sql) => { const t0 = Date.now(); const r = await conn.query(sql); console.log(`\n### ${t} (${Date.now() - t0} ms)\n${ser(r)}`); return r; };

await q('KPI as supplied (dupes included)', `
  SELECT COUNT(r.qc_detail_id) total, SUM(r.status='Review') review, COUNT(DISTINCT t.device_code) devices
  FROM qc_results r JOIN qc_transmissions t ON r.qc_trans_id=t.qc_trans_id
  JOIN devices_master d ON t.device_code=d.device_code
  WHERE t.sample_datetime BETWEEN '2026-12-01 00:00:00' AND '2026-12-03 23:59:59'`);

await q('KPI deduped by raw_message_id', `
  SELECT COUNT(r.qc_detail_id) total, SUM(r.status='Review') review, COUNT(DISTINCT t.device_code) devices
  FROM qc_results r
  JOIN (SELECT raw_message_id, MAX(qc_trans_id) id FROM qc_transmissions GROUP BY raw_message_id) k ON k.id=r.qc_trans_id
  JOIN qc_transmissions t ON t.qc_trans_id=r.qc_trans_id
  JOIN devices_master d ON t.device_code=d.device_code
  WHERE t.sample_datetime BETWEEN '2026-12-01 00:00:00' AND '2026-12-03 23:59:59'`);

await q('Summary as supplied (mixed lots)', `
  SELECT r.test_name, COUNT(*) n, ROUND(AVG(r.result_value),3) mean, ROUND(STDDEV_SAMP(r.result_value),3) sd
  FROM qc_results r JOIN qc_transmissions t ON r.qc_trans_id=t.qc_trans_id
  JOIN devices_master d ON t.device_code=d.device_code
  WHERE t.sample_datetime BETWEEN '2026-12-01 00:00:00' AND '2026-12-03 23:59:59' AND r.measurement_type IN ('M','C')
  GROUP BY r.test_name ORDER BY r.test_name`);

await q('Summary deduped + split by lot (correct)', `
  SELECT r.test_name, t.control_lot, t.control_level, COUNT(*) n,
         ROUND(AVG(r.result_value),3) mean, ROUND(STDDEV_SAMP(r.result_value),3) sd
  FROM qc_results r
  JOIN (SELECT raw_message_id, MAX(qc_trans_id) id FROM qc_transmissions GROUP BY raw_message_id) k ON k.id=r.qc_trans_id
  JOIN qc_transmissions t ON t.qc_trans_id=r.qc_trans_id
  JOIN devices_master d ON t.device_code=d.device_code
  WHERE t.sample_datetime BETWEEN '2026-12-01 00:00:00' AND '2026-12-03 23:59:59' AND r.measurement_type IN ('M','C')
  GROUP BY r.test_name, t.control_lot, t.control_level ORDER BY r.test_name, t.control_lot`);

await q('EXPLAIN list query', `EXPLAIN SELECT DATE_FORMAT(t.sample_datetime,'%d/%m/%Y %H:%i'), r.test_name
  FROM qc_results r JOIN qc_transmissions t ON r.qc_trans_id=t.qc_trans_id JOIN devices_master d ON t.device_code=d.device_code
  WHERE t.sample_datetime BETWEEN '2026-12-01 00:00:00' AND '2026-12-03 23:59:59' ORDER BY t.sample_datetime DESC LIMIT 500`);

await q('TZ inference', `SELECT t.qc_trans_id, t.sample_datetime, t.created_at, TIMESTAMPDIFF(MINUTE, t.sample_datetime, t.created_at) AS minutes_lag FROM qc_transmissions t ORDER BY t.qc_trans_id`);
await conn.end();

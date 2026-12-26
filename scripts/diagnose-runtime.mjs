import mariadb from 'mariadb';
import { labdbConfig } from './labdb.config.mjs';

const clean = (x) => JSON.parse(JSON.stringify(x, (_k, v) => typeof v === 'bigint' ? Number(v) : v));
const result = { live: {}, local: {} };

const live = await mariadb.createConnection({ ...labdbConfig(), database: undefined });
try {
  result.live.kpi = clean((await live.query(`
    SELECT COUNT(*) total, SUM(status='Pass') pass, SUM(status='Review') review,
           ROUND(SUM(status='Pass')*100.0/COUNT(*),1) pass_rate,
           COUNT(DISTINCT device_code) instruments
    FROM qc_report_ro.v_qc_result`))[0]);
  result.live.byTest = clean(await live.query(`
    SELECT device_code instrument, test_name test, parameter_group, measurement_type,
           COUNT(*) total, SUM(status='Pass') pass, SUM(status='Review') review,
           ROUND(SUM(status='Pass')*100.0/COUNT(*),1) pass_rate,
           ROUND(AVG(result_value),3) mean_value,
           ROUND(STDDEV_SAMP(result_value),3) sd_value
    FROM qc_report_ro.v_qc_result
    WHERE measurement_type IN ('M','C')
    GROUP BY device_code, test_name, parameter_group, measurement_type
    ORDER BY device_code, parameter_group, test_name`));
  result.live.byInstrument = clean(await live.query(`
    SELECT device_code instrument, COUNT(*) total,
           SUM(status='Pass') pass, SUM(status='Review') review,
           ROUND(SUM(status='Pass')*100.0/COUNT(*),1) pass_rate
    FROM qc_report_ro.v_qc_result GROUP BY device_code`));
  result.live.byLevel = clean(await live.query(`
    SELECT device_code instrument, control_level level, lot_number,
           COUNT(*) total, SUM(status='Pass') pass, SUM(status='Review') review,
           ROUND(SUM(status='Pass')*100.0/COUNT(*),1) pass_rate
    FROM qc_report_ro.v_qc_result GROUP BY device_code, control_level, lot_number
    ORDER BY device_code, control_level, lot_number`));
} finally { await live.end(); }

try {
  const local = await mariadb.createConnection({ host: '127.0.0.1', port: 3306, user: 'root', password: '1234', connectTimeout: 5000, dateStrings: true });
  try {
    result.local.connection = true;
    result.local.databases = clean(await local.query('SHOW DATABASES'));
    try {
      await local.query('USE bloodgas_qc');
      result.local.schema = clean(await local.query(`
        SELECT TABLE_NAME, TABLE_ROWS FROM information_schema.TABLES
        WHERE TABLE_SCHEMA='bloodgas_qc' ORDER BY TABLE_NAME`));
      result.local.users = clean(await local.query('SELECT COUNT(*) users, SUM(is_active=1) active_users FROM bloodgas_qc.users'));
      result.local.settings = clean(await local.query('SELECT COUNT(*) settings FROM bloodgas_qc.settings'));
      result.local.sessions = clean(await local.query('SELECT COUNT(*) sessions FROM bloodgas_qc.sessions'));
    } catch (e) { result.local.schemaError = `${e.code || ''}: ${e.message}`; }
  } finally { await local.end(); }
} catch (e) { result.local.connection = false; result.local.error = `${e.code || ''}: ${e.message}`; }

console.log(JSON.stringify(result, null, 2));

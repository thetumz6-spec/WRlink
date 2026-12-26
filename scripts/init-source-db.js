// จำลอง source DB (MariaDB) ที่จะเป็นที่มาของข้อมูล QC จริงในอนาคต
// โครงสร้างคอลัมน์หลัก "คล้าย hi.labresult" ของระบบ HI:
//   ln, labcode, lab_code_local, lab_name, labresult(text), unit, normal, comment
// + คอลัมน์เพิ่มเติมจากเครื่อง blood gas: result_datetime, instrument_code/name,
//   device_type, control_lot, strip_lot, level, sample_type, operator_id, extra_json
//
// ใช้: node scripts/init-source-db.js [--days 45]
import mariadb from 'mariadb';
import { getConfig } from '../src/config/env.js';

const config = getConfig();
const days = Math.max(1, Number(process.argv.includes('--days') ? process.argv[process.argv.indexOf('--days') + 1] : 45));

// analyte → labcode/lab_name/unit/decimals (คู่กับ analytes.source_code ใน bloodgas_qc)
const ANALYTES = [
  { code: '101', name: 'pH',              display: 'pH',              uom: '',      dec: 3, mean: 7.160, sd: 0.015, level1: true },
  { code: '102', name: 'pCO2',            display: 'pCO2',            uom: 'mmHg',  dec: 1, mean: 24.6,  sd: 1.2,   level1: true },
  { code: '103', name: 'pO2',             display: 'pO2',             uom: 'mmHg',  dec: 1, mean: 149.5, sd: 5.0,   level1: true },
  { code: '104', name: 'Hct',             display: 'Hematocrit',      uom: '%',     dec: 1, mean: 56.0,  sd: 1.5,   level1: true },
  { code: '105', name: 'Na',              display: 'Sodium (Na+)',    uom: 'mmol/L',dec: 1, mean: 117.8, sd: 2.0,   level1: true },
  { code: '106', name: 'K',               display: 'Potassium (K+)',  uom: 'mmol/L',dec: 2, mean: 1.87,  sd: 0.08,  level1: true },
  { code: '107', name: 'Cl',              display: 'Chloride (Cl-)',  uom: 'mmol/L',dec: 1, mean: 84.5,  sd: 1.5,   level1: true },
  { code: '108', name: 'iCa',             display: 'Ionized Calcium', uom: 'mmol/L',dec: 2, mean: 1.56,  sd: 0.06,  level1: true },
  { code: '109', name: 'Glu',             display: 'Glucose',         uom: 'mg/dL', dec: 0, mean: 75.0,  sd: 4.0,   level1: true },
  { code: '110', name: 'Lac',             display: 'Lactate',         uom: 'mmol/L',dec: 2, mean: 1.20,  sd: 0.12,  level1: true }
];
// ค่า target ของ level 2 และ 3 (คู่กับ qc_lot_targets ใน bloodgas_qc)
const LEVELS = {
  1: null, // ใช้ค่า default ของ ANALYTES
  2: { '101': [7.380, 0.020], '102': [41.0, 2.0],  '103': [95.0, 4.0],  '104': [42.0, 1.5], '105': [139.0, 2.0],
       '106': [4.00, 0.15],   '107': [104.0, 2.0], '108': [1.18, 0.05], '109': [150.0, 6.0],'110': [2.50, 0.20] },
  3: { '101': [7.575, 0.015], '102': [60.0, 2.5],  '103': [220.0, 8.0], '104': [62.0, 2.0], '105': [157.0, 2.5],
       '106': [6.50, 0.20],   '107': [125.0, 2.5], '108': [1.70, 0.06], '109': [301.0, 15.0],'110': [6.00, 0.40] }
};
const INSTRUMENTS = [
  { code: 'P07624', name: 'Nova Prime #P07624', type: 'Prime', facility: 'PHIBOON.ER' },
  { code: 'P07618', name: 'Nova Prime #P07618', type: 'Prime', facility: 'PHIBOON.ICU' }
];
const CONTROL_LOT = '26152023';
const STRIP_LOT = '201043';
const SAMPLE_TYPE = 'LQC';

// จุดที่ฝัง violation ไว้ตั้งใจ (instrument P07624) เพื่อทดสอบ Westgard
// key = `${labcode}:${level}`, value = { [daysAgo]: z }
const INJECTED = {
  '101:1': { 20: 3.3 },                                  // 1-3s
  '102:1': { 12: 2.2, 11: 2.3 },                         // 2-2s
  '106:2': { 9: 2.3, 8: -2.2 },                          // R-4s
  '105:1': { 6: 1.4, 5: 1.5, 4: 1.3, 3: 1.4 },           // 4-1s
  '104:3': Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, 0.5 + i * 0.045])), // 10x
  '103:2': { 15: 2.4 }                                   // 1-2s warning
};

let seedState = 42;
function rand() { seedState = (seedState * 1103515245 + 12345) % 2147483648; return seedState / 2147483648; }
function normalRandom() { // Box-Muller
  const u1 = Math.max(rand(), 1e-9); const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}
function round(value, decimals) { return Number(value.toFixed(decimals)); }

const connection = await mariadb.createConnection({
  host: config.db.host, port: config.db.port, user: config.db.user, password: config.db.password, multipleStatements: true
});
try {
  await connection.query(`CREATE DATABASE IF NOT EXISTS bg_source_sim CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await connection.query(`USE bg_source_sim`);
  await connection.query(`DROP TABLE IF EXISTS lab_result`);
  await connection.query(`
    CREATE TABLE lab_result (
      ln INT(11) UNSIGNED NOT NULL AUTO_INCREMENT,
      labcode VARCHAR(3) NOT NULL,
      lab_code_local VARCHAR(20) NOT NULL DEFAULT '',
      lab_name VARCHAR(255) DEFAULT NULL,
      labresult TEXT NOT NULL,
      unit VARCHAR(255) DEFAULT NULL,
      normal VARCHAR(255) DEFAULT NULL,
      comment TEXT DEFAULT NULL,
      result_datetime DATETIME NOT NULL,
      instrument_code VARCHAR(80) DEFAULT NULL,
      instrument_name VARCHAR(160) DEFAULT NULL,
      device_type VARCHAR(80) DEFAULT NULL,
      control_lot VARCHAR(80) DEFAULT NULL,
      strip_lot VARCHAR(80) DEFAULT NULL,
      level TINYINT UNSIGNED DEFAULT NULL,
      sample_type VARCHAR(30) DEFAULT 'LQC',
      operator_id VARCHAR(80) DEFAULT NULL,
      extra_json TEXT DEFAULT NULL,
      PRIMARY KEY (ln),
      KEY idx_result_dt (result_datetime),
      KEY idx_labcode (labcode)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);

  const today = new Date();
  today.setHours(6, 10, 0, 0);
  const rows = [];
  for (let d = days - 1; d >= 0; d--) {
    for (const inst of INSTRUMENTS) {
      for (const level of [1, 2, 3]) {
        for (const a of ANALYTES) {
          const levelCfg = LEVELS[level] || {};
          const [mean, sd] = levelCfg[a.code] || [a.mean, a.sd];
          const daysAgo = d;
          const injected = INJECTED[`${a.code}:${level}`]?.[daysAgo];
          const z = injected !== undefined ? injected : normalRandom();
          const value = round(mean + z * sd, a.dec);
          const when = new Date(today);
          when.setDate(when.getDate() - daysAgo);
          if (inst.code === 'P07618') when.setHours(6, 25, 0, 0);
          rows.push([
            a.code, a.code, a.display, String(value), a.uom,
            `${(mean - 2 * sd).toFixed(a.dec)} - ${(mean + 2 * sd).toFixed(a.dec)}`,
            '', when, inst.code, inst.name, inst.type, CONTROL_LOT, STRIP_LOT,
            level, SAMPLE_TYPE, inst.code === 'P07624' ? 'OP-014' : 'OP-012',
            JSON.stringify({ qc_class: 'LQC', source_sim: true })
          ]);
        }
      }
    }
  }

  const cols = 'labcode, lab_code_local, lab_name, labresult, unit, normal, comment, result_datetime, instrument_code, instrument_name, device_type, control_lot, strip_lot, level, sample_type, operator_id, extra_json';
  for (let i = 0; i < rows.length; i += 500) {
    await connection.batch(
      `INSERT INTO lab_result (${cols}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      rows.slice(i, i + 500)
    );
  }
  const [{ total }] = (await connection.query(`SELECT COUNT(*) AS total FROM lab_result`));
  console.log(`Simulated source DB ready: bg_source_sim.lab_result = ${total} rows (${days} days x ${INSTRUMENTS.length} instruments x 3 levels x 10 analytes)`);
} finally {
  await connection.end();
}

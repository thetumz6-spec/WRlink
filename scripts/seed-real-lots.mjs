// เติมน้ำยาควบคุม (Control materials), Lot และค่าเป้าหมาย (qc_lot_targets)
// จากเอกสาร Value Assignment Sheet จริง + ปรับค่า Lot 26152024 ให้ต่างจาก 26152023
// ใช้: node scripts/seed-real-lots.mjs
import mariadb from 'mariadb';
import { getConfig } from '../src/config/env.js';

const config = getConfig();

// analyte_id ใน bloodgas_qc:
// 1=pH, 2=pCO2, 3=pO2, 4=Hct, 5=Na, 6=K, 7=Cl, 8=iCa, 9=Glu, 10=Lac

// 1) ปรับค่าเป้าหมายของ Lot 26152024 (Nova Biomedical) ให้เป็นค่าเฉพาะของ Lot เอง (ต่างจาก 26152023)
const LOT_26152024_TARGETS = [
  // Level 1 (Acidosis / Low)
  [1, 1, 7.142, 0.015, 7.112, 7.172],
  [1, 2, 26.2,  1.3,   23.6,  28.8],
  [1, 3, 144.0, 5.0,   134.0, 154.0],
  [1, 4, 54.5,  1.5,   51.5,  57.5],
  [1, 5, 119.5, 2.0,   115.5, 123.5],
  [1, 6, 1.95,  0.08,  1.79,  2.11],
  [1, 7, 86.0,  1.5,   83.0,  89.0],
  [1, 8, 1.52,  0.06,  1.40,  1.64],
  [1, 9, 72.0,  4.0,   64.0,  80.0],
  [1, 10, 1.15, 0.12,  0.91,  1.39],
  // Level 2 (Normal)
  [2, 1, 7.395, 0.020, 7.355, 7.435],
  [2, 2, 42.1,  2.0,   38.1,  46.1],
  [2, 3, 98.4,  4.0,   90.4,  106.4],
  [2, 4, 41.2,  1.5,   38.2,  44.2],
  [2, 5, 140.5, 2.0,   136.5, 144.5],
  [2, 6, 4.12,  0.15,  3.82,  4.42],
  [2, 7, 103.5, 2.0,   99.5,  107.5],
  [2, 8, 1.20,  0.05,  1.10,  1.30],
  [2, 9, 146.0, 6.0,   134.0, 158.0],
  [2, 10, 2.40, 0.20,  2.00,  2.80],
  // Level 3 (Alkalosis / High)
  [3, 1, 7.590, 0.015, 7.560, 7.620],
  [3, 2, 62.5,  2.5,   57.5,  67.5],
  [3, 3, 214.0, 8.0,   198.0, 230.0],
  [3, 4, 60.5,  2.0,   56.5,  64.5],
  [3, 5, 158.5, 2.5,   153.5, 163.5],
  [3, 6, 6.35,  0.20,  5.95,  6.75],
  [3, 7, 123.0, 2.5,   118.0, 128.0],
  [3, 8, 1.66,  0.06,  1.54,  1.78],
  [3, 9, 292.0, 14.0,  264.0, 320.0],
  [3, 10, 5.80, 0.40,  5.00,  6.60]
];

// 2) Eurotrol GAS-ISE Metabolites (epoc26273.eVAD) — ครบ 3 Level (9 analytes ไม่มี Hct)
const EUROTROL_266_TARGETS = [
  // Level 1 (266-1-B515)
  [1, 1, 7.062, 0.030, 7.002, 7.122],
  [1, 2, 71.6,  4.3,   63.0,  80.2],
  [1, 3, 69.9,  7.9,   54.1,  85.7],
  [1, 5, 112.0, 3.0,   106.0, 118.0],
  [1, 6, 2.20,  0.20,  1.80,  2.60],
  [1, 7, 79.0,  2.5,   74.0,  84.0],
  [1, 8, 1.53,  0.085, 1.36,  1.70],
  [1, 9, 34.0,  4.5,   25.0,  43.0],
  [1, 10, 0.89, 0.15,  0.59,  1.19],
  // Level 2 (266-2-B510)
  [2, 1, 7.449, 0.030, 7.389, 7.509],
  [2, 2, 31.8,  3.75,  24.3,  39.3],
  [2, 3, 111.4, 7.9,   95.6,  127.2],
  [2, 5, 141.0, 3.0,   135.0, 147.0],
  [2, 6, 4.10,  0.20,  3.70,  4.50],
  [2, 7, 98.0,  3.5,   91.0,  105.0],
  [2, 8, 1.11,  0.04,  1.03,  1.19],
  [2, 9, 104.0, 7.5,   89.0,  119.0],
  [2, 10, 2.98, 0.335, 2.31,  3.65],
  // Level 3 (266-3-B519)
  [3, 1, 7.731, 0.030, 7.671, 7.791],
  [3, 2, 22.7,  3.75,  15.2,  30.2],
  [3, 3, 193.7, 14.55, 164.6, 222.8],
  [3, 5, 171.0, 3.5,   164.0, 178.0],
  [3, 6, 6.20,  0.30,  5.60,  6.80],
  [3, 7, 113.0, 4.0,   105.0, 121.0],
  [3, 8, 0.60,  0.035, 0.53,  0.67],
  [3, 9, 264.0, 29.0,  206.0, 322.0],
  [3, 10, 6.46, 0.725, 5.01,  7.91]
];

// 3) Abbott i-STAT TriControls Level 1 (Lot 301190, CLEW D49/A50) — ครบทั้ง 10 analytes รวม Hct
const ISTAT_301190_TARGETS = [
  [1, 1, 7.055, 0.025, 7.005, 7.105],
  [1, 2, 63.9,  3.75,  56.4,  71.4],
  [1, 3, 81.0,  7.5,   66.0,  96.0],
  [1, 4, 21.5,  1.5,   18.0,  24.0],
  [1, 5, 124.0, 2.25,  120.0, 129.0],
  [1, 6, 3.00,  0.15,  2.70,  3.30],
  [1, 7, 74.0,  2.5,   69.0,  79.0],
  [1, 8, 0.84,  0.045, 0.75,  0.93],
  [1, 9, 253.0, 21.25, 211.0, 296.0],
  [1, 10, 6.46, 0.435, 5.59,  7.33]
];

async function upsertTargets(conn, lotId, rows) {
  for (const [level, analyteId, mean, sd, low, high] of rows) {
    await conn.query(
      `INSERT INTO qc_lot_targets (qc_lot_id, level, analyte_id, target_mean, target_sd, range_mode, low_limit, high_limit, source)
       VALUES (?, ?, ?, ?, ?, 'sd', ?, ?, 'quoted')
       ON DUPLICATE KEY UPDATE
         target_mean = VALUES(target_mean),
         target_sd = VALUES(target_sd),
         low_limit = VALUES(low_limit),
         high_limit = VALUES(high_limit),
         source = 'quoted'`,
      [lotId, level, analyteId, mean, sd, low, high]
    );
  }
}

const conn = await mariadb.createConnection(config.db);
try {
  // 1) Update Lot 26152024 targets
  const [lot2] = await conn.query(`SELECT id FROM qc_lots WHERE lot_number = '26152024'`);
  if (lot2) {
    await upsertTargets(conn, lot2.id, LOT_26152024_TARGETS);
    console.log(`Updated Lot 26152024 (id=${lot2.id}): ${LOT_26152024_TARGETS.length} targets`);
  }

  // 2) Add Eurotrol GAS-ISE Metabolites + Lot 266-B515
  await conn.query(
    `INSERT IGNORE INTO control_materials (name, manufacturer, cat_no, matrix)
     VALUES ('Eurotrol GAS-ISE Metabolites (L1-3)', 'Eurotrol B.V.', '266.001-003.010', 'Aqueous buffered solution')`
  );
  const [matEuro] = await conn.query(
    `SELECT id FROM control_materials WHERE name = 'Eurotrol GAS-ISE Metabolites (L1-3)'`
  );
  await conn.query(
    `INSERT INTO qc_lots (control_material_id, lot_number, qc_name, expiry_date, opened_date, status)
     VALUES (?, '266-B515', 'Eurotrol-epoc-266', '2027-10-31', '2026-06-15', 'active')
     ON DUPLICATE KEY UPDATE
       qc_name = VALUES(qc_name),
       expiry_date = VALUES(expiry_date),
       opened_date = VALUES(opened_date),
       status = VALUES(status)`,
    [matEuro.id]
  );
  const [lotEuro] = await conn.query(`SELECT id FROM qc_lots WHERE lot_number = '266-B515'`);
  await upsertTargets(conn, lotEuro.id, EUROTROL_266_TARGETS);
  console.log(`Upserted Lot 266-B515 (id=${lotEuro.id}): ${EUROTROL_266_TARGETS.length} targets`);

  // 3) Add Abbott i-STAT TriControls + Lot 301190 (expired — ทดสอบสถานะหมดอายุ)
  await conn.query(
    `INSERT IGNORE INTO control_materials (name, manufacturer, cat_no, matrix)
     VALUES ('i-STAT TriControls (Level 1)', 'Abbott Point of Care', '06F11-01', 'Aqueous control')`
  );
  const [matIstat] = await conn.query(
    `SELECT id FROM control_materials WHERE name = 'i-STAT TriControls (Level 1)'`
  );
  await conn.query(
    `INSERT INTO qc_lots (control_material_id, lot_number, qc_name, expiry_date, opened_date, status)
     VALUES (?, '301190', 'iSTAT-TriControls-L1', '2026-10-31', '2026-02-01', 'expired')
     ON DUPLICATE KEY UPDATE
       qc_name = VALUES(qc_name),
       expiry_date = VALUES(expiry_date),
       opened_date = VALUES(opened_date),
       status = VALUES(status)`,
    [matIstat.id]
  );
  const [lotIstat] = await conn.query(`SELECT id FROM qc_lots WHERE lot_number = '301190'`);
  await upsertTargets(conn, lotIstat.id, ISTAT_301190_TARGETS);
  console.log(`Upserted Lot 301190 (id=${lotIstat.id}): ${ISTAT_301190_TARGETS.length} targets`);

  // Summary check
  const summary = await conn.query(
    `SELECT l.lot_number, l.qc_name, m.name AS material, l.opened_date, l.expiry_date, l.status,
            COUNT(t.id) AS target_count
     FROM qc_lots l
     JOIN control_materials m ON m.id = l.control_material_id
     LEFT JOIN qc_lot_targets t ON t.qc_lot_id = l.id
     GROUP BY l.id
     ORDER BY l.id`
  );
  console.table(summary);
} finally {
  await conn.end();
}

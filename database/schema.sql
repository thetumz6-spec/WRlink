-- ============================================================
-- Bloodgas QC Report — schema v2 (international-standard QC)
-- เป้าหมาย: MariaDB 10.4+ (เข้ากันได้ย้อนหลังกับ 10.1 ที่ใช้ LONGTEXT แทน JSON)
-- หมายเหตุ: seed ทั้งหมดใช้ INSERT IGNORE เพื่อไม่ทับการแก้ไขของผู้ใช้เมื่อรัน db:init ซ้ำ
-- ============================================================
CREATE DATABASE IF NOT EXISTS bloodgas_qc CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE bloodgas_qc;

-- ---------- users & sessions ----------
CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(80) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  display_name VARCHAR(160) NOT NULL,
  role ENUM('admin','qc_manager','operator','viewer') NOT NULL DEFAULT 'viewer',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sessions (
  token VARCHAR(128) NOT NULL PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

-- ---------- master: เครื่องวิเคราะห์ ----------
CREATE TABLE IF NOT EXISTS instruments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(80) NOT NULL UNIQUE,
  name VARCHAR(160),
  device_type VARCHAR(80),
  facility VARCHAR(160),
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ---------- master: analytes (รายการ test) ----------
-- source_code = รหัส labcode ฝั่งระบบต้นทาง (HI/labresult) ใช้จับคู่ตอน ingest
CREATE TABLE IF NOT EXISTS analytes (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  display_name VARCHAR(120) NOT NULL,
  uom VARCHAR(40) NOT NULL DEFAULT '',
  decimals TINYINT UNSIGNED NOT NULL DEFAULT 2,
  source_code VARCHAR(20),
  sort_order INT NOT NULL DEFAULT 0,
  is_active TINYINT(1) NOT NULL DEFAULT 1
);

-- ---------- เกณฑ์ต่อ analyte: TEa + Westgard ----------
CREATE TABLE IF NOT EXISTS analyte_settings (
  analyte_id INT UNSIGNED NOT NULL PRIMARY KEY,
  tea_mode ENUM('clia2024','ricos2020','custom','none') NOT NULL DEFAULT 'custom',
  tea_value DECIMAL(12,4) NULL,
  tea_unit ENUM('abs','pct') NOT NULL DEFAULT 'abs',
  tea_note VARCHAR(255),
  westgard LONGTEXT NOT NULL DEFAULT '{"r12s":1,"r13s":1,"r22s":1,"r4s":1,"r41s":1,"r10x":1}',
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_asettings_analyte FOREIGN KEY (analyte_id) REFERENCES analytes(id) ON DELETE CASCADE
);

-- ---------- น้ำยาควบคุม (control material) + lot ----------
CREATE TABLE IF NOT EXISTS control_materials (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(160) NOT NULL UNIQUE,
  manufacturer VARCHAR(160),
  cat_no VARCHAR(80),
  matrix VARCHAR(120),
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS qc_lots (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  control_material_id INT UNSIGNED NOT NULL,
  lot_number VARCHAR(80) NOT NULL UNIQUE,
  qc_name VARCHAR(120),
  expiry_date DATE NULL,
  opened_date DATE NULL,
  status ENUM('active','expired','retired') NOT NULL DEFAULT 'active',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_lots_material FOREIGN KEY (control_material_id) REFERENCES control_materials(id)
);

-- ---------- ค่าเป้าหมาย (quoted mean/SD) ต่อ lot + level + analyte ----------
CREATE TABLE IF NOT EXISTS qc_lot_targets (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  qc_lot_id INT UNSIGNED NOT NULL,
  level TINYINT UNSIGNED NOT NULL,
  analyte_id INT UNSIGNED NOT NULL,
  target_mean DECIMAL(12,4) NOT NULL,
  target_sd DECIMAL(12,4) NOT NULL,
  range_mode ENUM('sd','manual') NOT NULL DEFAULT 'sd',
  low_limit DECIMAL(12,4) NULL,
  high_limit DECIMAL(12,4) NULL,
  source ENUM('quoted','user') NOT NULL DEFAULT 'quoted',
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_lot_level_analyte (qc_lot_id, level, analyte_id),
  CONSTRAINT fk_targets_lot FOREIGN KEY (qc_lot_id) REFERENCES qc_lots(id) ON DELETE CASCADE,
  CONSTRAINT fk_targets_analyte FOREIGN KEY (analyte_id) REFERENCES analytes(id)
);

-- ---------- ผล QC ----------
CREATE TABLE IF NOT EXISTS qc_results (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  sample_date DATETIME NOT NULL,
  operator_id VARCHAR(80) NOT NULL DEFAULT '',
  sample_type VARCHAR(30) NOT NULL DEFAULT 'LQC',
  strip_lot VARCHAR(80),
  control_lot VARCHAR(80),
  facility VARCHAR(160),
  instrument_id INT UNSIGNED NULL,
  analyte_id INT UNSIGNED NOT NULL,
  qc_lot_id INT UNSIGNED NULL,
  level TINYINT UNSIGNED NULL,
  test_name VARCHAR(80) NOT NULL,
  result_value DECIMAL(12,4),
  reference_range VARCHAR(80),
  uom VARCHAR(40),
  interpretation ENUM('Pass','Review','Out') NOT NULL DEFAULT 'Pass',
  eval_status ENUM('pending','accepted','rejected') NOT NULL DEFAULT 'pending',
  rule_flags LONGTEXT NULL,
  z_score DECIMAL(10,4) NULL,
  is_warning TINYINT(1) NOT NULL DEFAULT 0,
  comment TEXT NULL,
  reviewed_by INT UNSIGNED NULL,
  reviewed_at DATETIME NULL,
  device_type VARCHAR(80),
  device_id VARCHAR(80),
  source_id INT UNSIGNED NULL,
  source_ref VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_qc_source (source_id, source_ref),
  INDEX idx_qc_sample_date (sample_date),
  INDEX idx_qc_analyte (analyte_id),
  INDEX idx_qc_instrument (instrument_id),
  INDEX idx_qc_lot_level (qc_lot_id, level),
  CONSTRAINT fk_results_analyte FOREIGN KEY (analyte_id) REFERENCES analytes(id),
  CONSTRAINT fk_results_instrument FOREIGN KEY (instrument_id) REFERENCES instruments(id),
  CONSTRAINT fk_results_lot FOREIGN KEY (qc_lot_id) REFERENCES qc_lots(id),
  CONSTRAINT fk_results_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id)
);

-- ---------- แหล่งข้อมูล (source DB แบบ hi.labresult) ----------
CREATE TABLE IF NOT EXISTS ingest_sources (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(160) NOT NULL UNIQUE,
  db_host VARCHAR(120) NOT NULL,
  db_port INT NOT NULL DEFAULT 3306,
  db_name VARCHAR(80) NOT NULL,
  db_user VARCHAR(80) NOT NULL,
  db_password VARCHAR(160) NOT NULL DEFAULT '',
  table_name VARCHAR(120) NOT NULL DEFAULT 'lab_result',
  column_mapping LONGTEXT NOT NULL DEFAULT '{}',
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  last_sync_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ingest_logs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  source_id INT UNSIGNED NOT NULL,
  started_at DATETIME NOT NULL,
  finished_at DATETIME NULL,
  rows_fetched INT NOT NULL DEFAULT 0,
  rows_inserted INT NOT NULL DEFAULT 0,
  rows_skipped INT NOT NULL DEFAULT 0,
  message TEXT,
  status ENUM('running','success','error') NOT NULL DEFAULT 'running',
  CONSTRAINT fk_logs_source FOREIGN KEY (source_id) REFERENCES ingest_sources(id) ON DELETE CASCADE
);

-- ---------- ค่าตั้งค่าทั่วไป ----------
CREATE TABLE IF NOT EXISTS settings (
  skey VARCHAR(80) NOT NULL PRIMARY KEY,
  svalue TEXT
);

-- ============================================================
-- Seed master data (INSERT IGNORE = ไม่ทับข้อมูลที่แก้ไขแล้ว)
-- ============================================================

-- analytes: 10 ตัวตาม legacy Meditop (Glu, Lac, pH, Cl, K, pCO2, iCa, Hct, Na, pO2)
-- source_code คู่กับ labcode ในตารางต้นทางแบบ hi.labresult
INSERT IGNORE INTO analytes (id, code, display_name, uom, decimals, source_code, sort_order) VALUES
  (1,  'pH',   'pH',              '',      3, '101', 10),
  (2,  'pCO2', 'pCO2',            'mmHg',  1, '102', 20),
  (3,  'pO2',  'pO2',             'mmHg',  1, '103', 30),
  (4,  'Hct',  'Hematocrit',      '%',     1, '104', 40),
  (5,  'Na',   'Sodium (Na+)',    'mmol/L',1, '105', 50),
  (6,  'K',    'Potassium (K+)',  'mmol/L',2, '106', 60),
  (7,  'Cl',   'Chloride (Cl-)',  'mmol/L',1, '107', 70),
  (8,  'iCa',  'Ionized Calcium', 'mmol/L',2, '108', 80),
  (9,  'Glu',  'Glucose',         'mg/dL', 0, '109', 90),
  (10, 'Lac',  'Lactate',         'mmol/L',2, '110', 100);

-- เกณฑ์ต่อ analyte: TEa (CLIA 2024 เป็นค่าเริ่มต้น, ตัวที่ CLIA ไม่ระบุใช้ Ricos 2020 + ระบุใน tea_note)
-- Westgard 6 rules เปิดครบทุกตัว
INSERT IGNORE INTO analyte_settings (analyte_id, tea_mode, tea_value, tea_unit, tea_note, westgard) VALUES
  (1,  'clia2024', 0.04,   'abs', 'CLIA 2024: ±0.04 pH units',                                        '{"r12s":1,"r13s":1,"r22s":1,"r4s":1,"r41s":1,"r10x":1}'),
  (2,  'clia2024', 5.0,    'abs', 'CLIA: ±5 mmHg หรือ ±8% (เลือกค่าที่ใหญ่กว่า)',                      '{"r12s":1,"r13s":1,"r22s":1,"r4s":1,"r41s":1,"r10x":1}'),
  (3,  'clia2024', 5.0,    'abs', 'CLIA: ±5 mmHg หรือ ±3% (เลือกค่าที่ใหญ่กว่า)',                      '{"r12s":1,"r13s":1,"r22s":1,"r4s":1,"r41s":1,"r10x":1}'),
  (4,  'clia2024', 6.0,    'pct', 'CLIA 2024: ±6%',                                                   '{"r12s":1,"r13s":1,"r22s":1,"r4s":1,"r41s":1,"r10x":1}'),
  (5,  'clia2024', 4.0,    'abs', 'CLIA 2024: ±4 mmol/L',                                             '{"r12s":1,"r13s":1,"r22s":1,"r4s":1,"r41s":1,"r10x":1}'),
  (6,  'clia2024', 0.5,    'abs', 'CLIA 2024: ±0.5 mmol/L',                                           '{"r12s":1,"r13s":1,"r22s":1,"r4s":1,"r41s":1,"r10x":1}'),
  (7,  'clia2024', 5.0,    'pct', 'CLIA 2024: ±5%',                                                   '{"r12s":1,"r13s":1,"r22s":1,"r4s":1,"r41s":1,"r10x":1}'),
  (8,  'ricos2020', 3.0,   'pct', 'Ricos 2020 (biological variation) — CLIA ไม่ระบุ iCa, ปรับได้',     '{"r12s":1,"r13s":1,"r22s":1,"r4s":1,"r41s":1,"r10x":1}'),
  (9,  'clia2024', 10.0,   'pct', 'CLIA: ±10% หรือ ±5.4 mg/dL (เลือกค่าที่ใหญ่กว่า)',                  '{"r12s":1,"r13s":1,"r22s":1,"r4s":1,"r41s":1,"r10x":1}'),
  (10, 'ricos2020', 20.0,  'pct', 'Ricos 2020 (biological variation) — CLIA ไม่ระบุ Lactate, ควรยืนยันค่า', '{"r12s":1,"r13s":1,"r22s":1,"r4s":1,"r41s":1,"r10x":1}');

-- เครื่อง (จาก NovaNet screenshot)
INSERT IGNORE INTO instruments (code, name, device_type, facility) VALUES
  ('P07624', 'Nova Prime #P07624', 'Prime', 'PHIBOON.ER'),
  ('P07618', 'Nova Prime #P07618', 'Prime', 'PHIBOON.ICU');

-- น้ำยาควบคุม
INSERT IGNORE INTO control_materials (id, name, manufacturer, cat_no, matrix) VALUES
  (1, 'Blood Gas QC (Level 1-3)', 'Nova Biomedical', '—', 'Aqueous control');

-- Lot (lot 2 ใกล้หมดอายุ — ใช้ทดสอบการเตือน expiry)
INSERT IGNORE INTO qc_lots (id, control_material_id, lot_number, qc_name, expiry_date, opened_date, status) VALUES
  (1, 1, '26152023', 'BG-26152023', '2027-06-30', '2026-01-15', 'active'),
  (2, 1, '26152024', 'BG-26152024', '2026-12-20', '2026-06-01', 'active');

-- ค่าเป้าหมาย quoted (mean/SD) ต่อ lot × level(1-3) × analyte — อ้างอิงตัวเลขจาก Meditop/NovaNet screenshot
-- analyte_id: 1=pH 2=pCO2 3=pO2 4=Hct 5=Na 6=K 7=Cl 8=iCa 9=Glu 10=Lac
INSERT IGNORE INTO qc_lot_targets (qc_lot_id, level, analyte_id, target_mean, target_sd, range_mode, source) VALUES
  -- Lot 26152023
  (1,1,1, 7.160, 0.015, 'sd', 'quoted'), (1,1,2, 24.6, 1.2, 'sd', 'quoted'),  (1,1,3, 149.5, 5.0, 'sd', 'quoted'),
  (1,1,4, 56.0,  1.5,  'sd', 'quoted'), (1,1,5, 117.8, 2.0, 'sd', 'quoted'), (1,1,6, 1.87,  0.08, 'sd', 'quoted'),
  (1,1,7, 84.5,  1.5,  'sd', 'quoted'), (1,1,8, 1.56,  0.06, 'sd', 'quoted'), (1,1,9, 75.0,  4.0,  'sd', 'quoted'),
  (1,1,10, 1.20, 0.12, 'sd', 'quoted'),
  (1,2,1, 7.380, 0.020, 'sd', 'quoted'), (1,2,2, 41.0,  2.0, 'sd', 'quoted'), (1,2,3, 95.0,  4.0,  'sd', 'quoted'),
  (1,2,4, 42.0,  1.5,  'sd', 'quoted'), (1,2,5, 139.0, 2.0, 'sd', 'quoted'), (1,2,6, 4.00,  0.15, 'sd', 'quoted'),
  (1,2,7, 104.0, 2.0,  'sd', 'quoted'), (1,2,8, 1.18,  0.05, 'sd', 'quoted'), (1,2,9, 150.0, 6.0,  'sd', 'quoted'),
  (1,2,10, 2.50, 0.20, 'sd', 'quoted'),
  (1,3,1, 7.575, 0.015, 'sd', 'quoted'), (1,3,2, 60.0,  2.5, 'sd', 'quoted'), (1,3,3, 220.0, 8.0,  'sd', 'quoted'),
  (1,3,4, 62.0,  2.0,  'sd', 'quoted'), (1,3,5, 157.0, 2.5, 'sd', 'quoted'), (1,3,6, 6.50,  0.20, 'sd', 'quoted'),
  (1,3,7, 125.0, 2.5,  'sd', 'quoted'), (1,3,8, 1.70,  0.06, 'sd', 'quoted'), (1,3,9, 301.0, 15.0, 'sd', 'quoted'),
  (1,3,10, 6.00, 0.40, 'sd', 'quoted'),
  -- Lot 26152024 (ค่าเดียวกัน — ตามจริงแต่ละ lot มีค่าจาก package insert ของตัวเอง)
  (2,1,1, 7.160, 0.015, 'sd', 'quoted'), (2,1,2, 24.6, 1.2, 'sd', 'quoted'),  (2,1,3, 149.5, 5.0, 'sd', 'quoted'),
  (2,1,4, 56.0,  1.5,  'sd', 'quoted'), (2,1,5, 117.8, 2.0, 'sd', 'quoted'), (2,1,6, 1.87,  0.08, 'sd', 'quoted'),
  (2,1,7, 84.5,  1.5,  'sd', 'quoted'), (2,1,8, 1.56,  0.06, 'sd', 'quoted'), (2,1,9, 75.0,  4.0,  'sd', 'quoted'),
  (2,1,10, 1.20, 0.12, 'sd', 'quoted'),
  (2,2,1, 7.380, 0.020, 'sd', 'quoted'), (2,2,2, 41.0,  2.0, 'sd', 'quoted'), (2,2,3, 95.0,  4.0,  'sd', 'quoted'),
  (2,2,4, 42.0,  1.5,  'sd', 'quoted'), (2,2,5, 139.0, 2.0, 'sd', 'quoted'), (2,2,6, 4.00,  0.15, 'sd', 'quoted'),
  (2,2,7, 104.0, 2.0,  'sd', 'quoted'), (2,2,8, 1.18,  0.05, 'sd', 'quoted'), (2,2,9, 150.0, 6.0,  'sd', 'quoted'),
  (2,2,10, 2.50, 0.20, 'sd', 'quoted'),
  (2,3,1, 7.575, 0.015, 'sd', 'quoted'), (2,3,2, 60.0,  2.5, 'sd', 'quoted'), (2,3,3, 220.0, 8.0,  'sd', 'quoted'),
  (2,3,4, 62.0,  2.0,  'sd', 'quoted'), (2,3,5, 157.0, 2.5, 'sd', 'quoted'), (2,3,6, 6.50,  0.20, 'sd', 'quoted'),
  (2,3,7, 125.0, 2.5,  'sd', 'quoted'), (2,3,8, 1.70,  0.06, 'sd', 'quoted'), (2,3,9, 301.0, 15.0, 'sd', 'quoted'),
  (2,3,10, 6.00, 0.40, 'sd', 'quoted');

-- แหล่งข้อมูลจำลอง (โครงสร้างคอลัมน์แบบ hi.labresult + field จากเครื่อง blood gas)
-- เมื่อข้อมูลจริงมา: แก้ db_host/db_name/db_user/db_password/table_name/column_mapping ผ่านหน้าตั้งค่า
INSERT IGNORE INTO ingest_sources (id, name, db_host, db_port, db_name, db_user, db_password, table_name, column_mapping, is_active) VALUES
  (1, 'HI Lab (จำลอง bg_source_sim)', '127.0.0.1', 3306, 'bg_source_sim', 'root', '1234', 'lab_result',
   '{"source_ref":"ln","labcode":"labcode","lab_name":"lab_name","result_value":"labresult","uom":"unit","reference_range":"normal","sample_date":"result_datetime","instrument_code":"instrument_code","instrument_name":"instrument_name","device_type":"device_type","control_lot":"control_lot","strip_lot":"strip_lot","level":"level","operator_id":"operator_id","sample_type":"sample_type","comment":"comment"}',
   1);

-- ค่าตั้งค่าทั่วไป
INSERT IGNORE INTO settings (skey, svalue) VALUES
  ('org_name', 'โรงพยาบาล (Bloodgas QC)'),
  ('org_short', 'PHIBOON'),
  ('lot_expiry_warning_days', '30'),
  ('qc_run_count_per_day', '1');

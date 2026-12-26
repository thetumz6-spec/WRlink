-- ============================================================
-- labdb read-only layer (ข้อเสนอ — ยังไม่รัน)
-- เป้าหมาย: เปิด contract ที่นิ่งให้แอปอ่าน โดยไม่แตะตารางจริงของ labdb
-- รันบนเซิร์ฟเวอร์ 192.168.60.102 ด้วยบัญชีที่มีสิทธิ์ CREATE VIEW (เช่น hiuser เฉพาะช่วงติดตั้ง)
-- ============================================================

CREATE DATABASE IF NOT EXISTS qc_report_ro
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- ------------------------------------------------------------
-- 1) ตัดรายการซ้ำ: เก็บ qc_trans_id ล่าสุดต่อ 1 ข้อความ (raw_message_id)
--    fallback = คีย์จาก device + เวลา + lot + level เมื่อ raw_message_id ว่าง
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW qc_report_ro.v_qc_transmission AS
SELECT t.*
FROM labdb.qc_transmissions t
JOIN (
  SELECT
    COALESCE(NULLIF(raw_message_id, ''),
             CONCAT_WS('|', device_code, sample_datetime, control_lot, control_level, overall_status)) AS msg_key,
    MAX(qc_trans_id) AS keep_id
  FROM labdb.qc_transmissions
  GROUP BY msg_key
) k ON k.keep_id = t.qc_trans_id;

-- ------------------------------------------------------------
-- 2) Fact view: 1 แถว = 1 พารามิเตอร์ของ 1 รอบ QC (พร้อม join device)
--    * LEFT JOIN devices_master เพื่อไม่ให้ข้อมูลหายเมื่อยังไม่ลงทะเบียนเครื่อง
--    * lot_number = ส่วนท้ายของ control_lot (รูปแบบ "<level>^<lot>" เช่น S9030^1865090)
-- ------------------------------------------------------------
CREATE OR REPLACE VIEW qc_report_ro.v_qc_result AS
SELECT
  r.qc_detail_id                                              AS id,
  t.qc_trans_id,
  t.sample_datetime,
  DATE(t.sample_datetime)                                     AS sample_date,
  t.device_code,
  COALESCE(NULLIF(d.device_name, ''), t.device_code)          AS device_name,
  COALESCE(NULLIF(d.facility_location, ''), 'ไม่ระบุ')        AS facility_location,
  d.device_model,
  t.operator_id,
  t.sample_type,
  NULLIF(t.sensor_lot, '')                                    AS strip_lot,
  t.control_lot,
  SUBSTRING_INDEX(t.control_lot, '^', -1)                     AS lot_number,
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
  NULLIF(r.comments, '')                                      AS comments,
  t.overall_status,
  t.raw_message_id
FROM labdb.qc_results r
JOIN qc_report_ro.v_qc_transmission t ON t.qc_trans_id = r.qc_trans_id
LEFT JOIN labdb.devices_master d      ON d.device_code = t.device_code;

-- ------------------------------------------------------------
-- 3) KPI cards (ตาม SQL 1.1 แต่ตัดซ้ำแล้ว)
-- ------------------------------------------------------------
-- SELECT COUNT(*)                                            AS total_results,
--        ROUND(SUM(status = 'Pass') * 100.0 / NULLIF(COUNT(*), 0), 1) AS pass_rate,
--        SUM(status = 'Review')                              AS needs_review,
--        COUNT(DISTINCT device_code)                         AS active_devices
-- FROM qc_report_ro.v_qc_result
-- WHERE sample_datetime >= ? AND sample_datetime < ? + INTERVAL 1 DAY
--   /* AND facility_location = ? */
--   /* AND test_name = ? */
--   /* AND status = ? */;

-- ------------------------------------------------------------
-- 4) ตารางรายการผล QC (ตาม SQL 1.2)
-- ------------------------------------------------------------
-- SELECT id,
--        DATE_FORMAT(sample_datetime, '%d/%m/%Y %H:%i') AS sample_date_time,
--        operator_id, sample_type,
--        COALESCE(strip_lot, '-')                       AS strip_lot,
--        control_lot, control_level, facility_location,
--        test_name, parameter_group, result_text, unit,
--        COALESCE(NULLIF(ref_range_text, ''), '-')      AS reference_range,
--        status, comments
-- FROM qc_report_ro.v_qc_result
-- WHERE sample_datetime >= ? AND sample_datetime < ? + INTERVAL 1 DAY
--   /* AND facility_location = ? */
--   /* AND test_name = ? */
--   /* AND status = ? */
-- ORDER BY sample_datetime DESC, id
-- LIMIT ? OFFSET ?;

-- ------------------------------------------------------------
-- 5) สรุปสถิติ: ต้องแยก lot + level (มิฉะนั้น SD คือความต่างระหว่าง lot ไม่ใช่ imprecision)
-- ------------------------------------------------------------
-- SELECT test_name, parameter_group, unit, control_level, lot_number,
--        COUNT(*)                                             AS total,
--        SUM(status = 'Pass')                                 AS pass_count,
--        SUM(status = 'Review')                               AS review_count,
--        ROUND(SUM(status = 'Pass') * 100.0 / COUNT(*), 1)    AS pass_rate,
--        ROUND(AVG(result_value), 3)                          AS mean_val,
--        ROUND(STDDEV_SAMP(result_value), 3)                  AS sd_val,
--        ROUND(STDDEV_SAMP(result_value) / NULLIF(AVG(result_value), 0) * 100, 2) AS cv_pct
-- FROM qc_report_ro.v_qc_result
-- WHERE measurement_type IN ('M', 'C')
--   AND sample_datetime >= ? AND sample_datetime < ? + INTERVAL 1 DAY
-- GROUP BY test_name, parameter_group, unit, control_level, lot_number
-- -- ไม่ตัด lot ที่มี n = 1 ออก เพื่อให้ตารางยังแสดงครบ; ให้แอปแสดง SD เป็น "—" เมื่อ n < 2
-- ORDER BY FIELD(parameter_group, 'Blood Gas', 'Electrolytes', 'Metabolites', 'Oximetry', 'Calculated', 'General'),
--          FIELD(test_name, 'pH', 'pCO2', 'pO2', 'pH(T)', 'pCO2(T)', 'pO2(T)',
--                'K+', 'Na+', 'Ca++', 'Cl-', 'Glu', 'Lac', 'tHb', 'sO2', 'Hct', 'HCO3-', 'ABE');

-- ------------------------------------------------------------
-- 6) Dropdown filters
-- ------------------------------------------------------------
-- SELECT DISTINCT device_code, device_name, facility_location
-- FROM qc_report_ro.v_qc_result
-- ORDER BY facility_location, device_code;

-- SELECT DISTINCT test_name, parameter_group
-- FROM qc_report_ro.v_qc_result
-- WHERE measurement_type IN ('M', 'C')      -- ตัด T (Input) ออกจากตัวเลือกสถิติ
-- ORDER BY parameter_group, test_name;

-- SELECT DISTINCT control_level, lot_number, control_lot
-- FROM qc_report_ro.v_qc_result
-- ORDER BY control_level, lot_number;

-- ------------------------------------------------------------
-- 7) ซีรีส์สำหรับหน้ารายละเอียด / Levey-Jennings
--    ใช้ ref_low/ref_high ของ lot เป็นขอบเขต (ยังไม่มี target mean/SD ที่ยืนยัน)
-- ------------------------------------------------------------
-- SELECT id, sample_datetime, result_value, result_text,
--        ref_low, ref_high, status, comments
-- FROM qc_report_ro.v_qc_result
-- WHERE device_code = ? AND test_name = ? AND control_level = ? AND lot_number = ?
--   AND sample_datetime >= ? AND sample_datetime < ? + INTERVAL 1 DAY
-- ORDER BY sample_datetime, id;

-- ------------------------------------------------------------
-- 8) สิทธิ์อ่านอย่างเดียว (แนะนำสำหรับแอป)
-- ------------------------------------------------------------
-- CREATE USER IF NOT EXISTS 'qc_reader'@'%' IDENTIFIED BY '<ตั้งรหัสใหม่>';
-- GRANT SELECT ON qc_report_ro.* TO 'qc_reader'@'%';
-- FLUSH PRIVILEGES;

-- ============================================================
-- หมายเหตุ: การแก้ต้นเหตุ (ทำที่ตัวรับ HL7 ไม่ใช่ที่แอป)
--   1) ตรวจรายการซ้ำ:
--      SELECT raw_message_id, COUNT(*) n FROM labdb.qc_transmissions
--      GROUP BY raw_message_id HAVING n > 1;
--   2) ลบซ้ำ (เก็บ id ล่าสุด) — ต้องสำรองข้อมูลก่อน
--   3) เปลี่ยน raw_message_id เป็น NULL ได้ + เพิ่ม UNIQUE KEY
--   4) เปลี่ยน FK devices_master เป็น ON DELETE RESTRICT
--      (ปัจจุบัน CASCADE: ลบเครื่อง = ลบประวัติ QC ทั้งหมด)
-- ============================================================

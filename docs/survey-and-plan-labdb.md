# รายงานสำรวจและแผนเชื่อมต่อข้อมูลจริง — `labdb` @ 192.168.60.102

**วันที่สำรวจ:** 3 ธันวาคม 2026
**โปรเจกต์:** Bloodgas QC Report (`D:\api\qc-report-app -dev`)
**ขอบเขต:** ตรวจสอบการเชื่อมต่อ ทดสอบ SQL ทั้ง 5 ชุดที่ให้มา ตรวจคุณภาพข้อมูล และจัดทำแผนเชื่อมระบบ
**สถานะ:** ติดตั้ง read-only views และผูกโหมด live labdb ในโค้ดแล้ว — ไม่แก้หรือลบข้อมูล QC ต้นทาง

---

## 1. บทสรุปสำหรับผู้บริหาร

1. **เชื่อมต่อได้จริง** — เซิร์ฟเวอร์ `192.168.60.102:3306` เป็น MariaDB **11.8.6** ฐานข้อมูล `labdb` มีครบ 3 ตาราง (`devices_master`, `qc_transmissions`, `qc_results`) พร้อมข้อมูลทดสอบ 14 รอบ / 167 ผล
2. **SQL ทั้ง 5 ชุดรันผ่าน** แต่ตัวเลขที่ได้ **ยังไม่ควรใช้เป็น KPI จริง** เพราะมี 2 ปัญหาใหญ่:
   - **ข้อมูลซ้ำ**: 14 รอบเหลือจริงเพียง **4 รอบ** (ข้อความ `raw_message_id` 46 และ 52 ถูกบันทึกซ้ำรายการละ 6 ครั้ง) → ผลจริง **47 รายการ ไม่ใช่ 167** และ Pass rate 89.4% ไม่ใช่ 91.0%
   - **SD ในหน้าสรุปคำนวณข้าม lot** → K+ ได้ SD 0.711 ทั้งที่แต่ละ lot มีเพียง 1 จุด (คำนวณ SD ไม่ได้เลย) ตัวเลข SD/CV จึงเป็นความต่างระหว่างน้ำยา ไม่ใช่ความแม่นของเครื่อง
3. **ฟิลด์ระดับน้ำยาและ Lot ยังเป็นค่าตัวอย่าง** — `control_lot = '12^QC #'`, `control_level = '12'` ตามรูปแบบ `<level>^<lot>` แต่ lot เป็นคำว่า `QC #` แสดงว่าเครื่องส่งข้อมูลทดสอบ (device `ABL90^test01`) ยังไม่ได้ตั้งค่า lot จริง
4. **คำแนะนำ:** เชื่อมแบบ **อ่านอย่างเดียวผ่าน View** (`qc_report_ro`) เป็นเฟสแรก — ใช้ SQL ที่ให้มาเกือบตรงตัว เปลี่ยนแอปให้ดึงข้อมูลสดจาก labdb โดยไม่คัดลอกข้อมูลและไม่เขียนลง labdb จากนั้นค่อยพิจารณา ETL/Westgard เต็มรูปแบบเมื่อได้ข้อมูลเครื่องจริง
5. **ระยะเวลาประมาณ 4–5 วันทำการ** แบ่ง 6 ระยะ (ดูหัวข้อ 8) โดยมีงานเร่งด่วน 3 อย่าง: ตัดข้อมูลซ้ำ, ยืนยันความหมาย lot/level, และลงทะเบียนเครื่องจริงใน `devices_master`

**สิ่งที่ดำเนินการแล้วในรอบนี้:** สร้าง schema/view `qc_report_ro`, สร้างบัญชี `qc_reader` ที่มี `SELECT` เฉพาะ `qc_report_ro`, ตั้ง `QC_DATA_SOURCE=labdb`, และผูก API Results/Summary/Detail/Options ให้ใช้ข้อมูลจริงผ่าน view

---

## 2. สภาพแวดล้อมที่สำรวจ

| รายการ | ค่าที่พบ |
|---|---|
| Host / Port | `192.168.60.102` / `3306` (TCP เปิด, ping ICMP ไม่ตอบ — ปกติของ firewall) |
| DBMS | MariaDB `11.8.6-MariaDB-5ubuntu0.1` (Ubuntu) |
| Character set | Server `utf8mb4` / `utf8mb4_uca1400_ai_ci`; ตาราง QC ใช้ `utf8mb4_unicode_ci` |
| Time zone เซิร์ฟเวอร์ | `SYSTEM` = **UTC** (`NOW()` = 07:11 ขณะเวลาไทย 14:11) |
| Databases | `labdb`, `test_db` (ว่าง), `mysql`, `sys`, `performance_schema`, `information_schema` |
| ตารางใน `labdb` | `devices_master`, `qc_transmissions`, `qc_results`, `lab` (1,453), `labresult` (15), `lab_lis_mapping` (98), `lbbk` (1), `incoth` (0) |
| บัญชีที่ใช้สำรวจ | `hiuser@%` — **ALL PRIVILEGES ON *.* WITH GRANT OPTION** (สิทธิ์สูงเกินจำเป็นสำหรับแอป) |
| บัญชีอื่น | `admin_db`, `root@localhost`, `mariadb.sys`, `mysql` |
| แอปฝั่งเครื่องนี้ | Node v23.6.0, `mariadb` driver ^3.4.0, Fastify 5; XAMPP ที่ `C:\xampp` (MariaDB local **ยังไม่รัน**), port 3000 ไม่ได้เปิด |
| ข้อมูลจริงของ HI | `labresult` มี 1 ผลผู้ป่วย (`ln 261201445401`) — เป็นชุดข้อมูลทดสอบ ไม่ใช่ production |

> **หมายเหตุ time zone:** ตาม comment ของตาราง `sample_datetime` ระบุว่ามาจาก `MSH-7` หรือ `OBR-22` ของ HL7 ซึ่งโดยปกติเป็น **เวลาท้องถิ่นของเครื่อง** (เวลาไทย) ส่วน `created_at` เป็นเวลาเซิร์ฟเวอร์ (UTC) จึงต้องถือว่า `sample_datetime` เป็น wall time ของ Asia/Bangkok และ **ห้ามใช้ `NOW()`/`CURDATE()` ของเซิร์ฟเวอร์** ในการกรอง "วันนี้" โดยไม่ตั้ง session time zone

---

## 3. โครงสร้างข้อมูลจริง

### 3.1 ความสัมพันธ์

```
devices_master (1)
   │ device_code  (FK, ON DELETE CASCADE)
   ▼
qc_transmissions (14)  ── 1 รอบ QC = 1 ข้อความ HL7
   │ qc_trans_id  (FK, ON DELETE CASCADE)
   ▼
qc_results (167)       ── 1 รอบ = หลายพารามิเตอร์ (11–12 แถว)
```

### 3.2 ฟิลด์สำคัญ

**`devices_master`** (PK `device_code`)
`device_code`, `device_name`, `facility_location`, `device_model` (default `ABL90 FLEX`), `serial_number`, `ip_address`, `is_active`, timestamps

**`qc_transmissions`** (PK `qc_trans_id`, FK → devices_master)
`device_code`, `sample_datetime`, `operator_id`, `sample_type` (LQC/AutoCheck/Ampoule), `control_level` (ตั้งใจให้เป็น `Level 1..3` หรือ `S9030`), `control_lot` (รูปแบบ `<level>^<lot>` เช่น `S9030^1865090`), `sensor_lot`, `overall_status` ENUM(Pass, Review), `raw_message_id` (MSH-10), `created_at`
Index: `(device_code, sample_datetime)`, `(sample_datetime)`, `(control_lot)` — **ไม่มี index/unique บน `raw_message_id`**

**`qc_results`** (PK `qc_detail_id`, FK → qc_transmissions)
`test_name`, `parameter_group`, `measurement_type` (M=วัด, C=คำนวณ, I=นำเข้า), `result_value` DECIMAL(12,4), `result_text`, `unit`, `ref_low`, `ref_high`, `ref_range_text`, `status` ENUM(**Pass, Review** เท่านั้น), `comments` (รหัส NTE เช่น 210, 1228), `created_at`
Index: `(qc_trans_id, test_name)`, `(test_name, status)`, `(test_name, result_value)`

### 3.3 ข้อมูลปัจจุบัน

| รายการ | ค่า |
|---|---|
| จำนวนรอบ (แถว) | 14 |
| จำนวนรอบที่ไม่ซ้ำ | **4** (`raw_message_id` 40, 46, 52, 58) |
| จำนวนผล (แถว) | 167 |
| จำนวนผลที่ไม่ซ้ำ | **47** (รอบละ 11–12 พารามิเตอร์) |
| ช่วงเวลา | `2026-12-01 00:49:27` → `2026-12-03 04:01:42` |
| เครื่อง | 1 (`ABL90^test01`, model `ABL90 FLEX`) |
| Facility | 1 (`ABL90^test01` — เป็นค่าเดียวกับรหัสเครื่อง) |
| Lot / Level | `2^QC #`, `5^QC #`, `10^QC #`, `12^QC #` (level = 2, 5, 10, 12) |
| พารามิเตอร์ | 12 ตัว ใน 5 กลุ่ม |

พารามิเตอร์ที่พบ: `pH(T)`, `pCO2(T)`, `pO2(T)` (Blood Gas, C) · `K+`, `Na+`, `Ca++`, `Cl-` (Electrolytes, M) · `Glu`, `Lac` (Metabolites, M) · `tHb`, `sO2` (Oximetry, M) · `T` (Input, I)

---

## 4. ผลทดสอบ SQL ทั้ง 5 ชุด

| # | คำสั่ง | ผลลัพธ์จริง | ข้อสังเกต |
|---|---|---|---|
| 1.1 | KPI 4 ใบ | total **167**, pass rate **91.0%**, review **15**, devices **1** | ตัวเลขบวมจากข้อมูลซ้ำ; ค่า devices ถูกต้อง |
| 1.2 | ตารางรายการผล | 167 แถว (แสดง 12 แถวแรก) | ทำงานได้; `facility_location` เป็นรหัสเครื่อง, `control_lot` แสดง `12^QC #` |
| 2.1 | สรุปต่อ test | 11 แถว (ไม่รวม `T`) | **Mean/SD ผสม 4 lot** → SD ผิดความหมาย; `sO2` มี 13 จุด (ขาด 1 จุดในรอบที่ 1) |
| 3a | Facility dropdown | 1 แถว | ใช้ได้ แต่ label ไม่สื่อความหมาย |
| 3b | Test dropdown | 12 แถว | รวม `T` (Input) ซึ่งไม่ควรอยู่ในสถิติ |

**ตัวเลขหลังตัดข้อมูลซ้ำ (ตรวจแล้วด้วย `GROUP BY raw_message_id`):** total **47**, review **5**, pass rate **89.4%**, devices 1
**หลังแยกตาม lot:** ทุก lot มีเพียง 1 จุด → `STDDEV_SAMP` = NULL ทุกตัว (SD ที่ SQL เดิมแสดงเป็นความต่างระหว่าง lot ทั้งหมด)

---

## 5. ปัญหาข้อมูลที่พบ

| ระดับ | ปัญหา | หลักฐาน | ผลกระทบ | วิธีแก้ |
|---|---|---|---|---|
| **P0** | รอบ QC ซ้ำ (ตัวรับบันทึกซ้ำ ห่างกัน ~60 วินาที) | `raw_message_id` 46 และ 52 มีรายการละ 6 แถว; 167 → 47 | KPI, pass rate, สถิติ เพี้ยนทั้งหมด | View ตัดซ้ำ (ชั่วคราว) + เพิ่ม `UNIQUE(raw_message_id)` ที่ตัวรับ (ถาวร) |
| **P0** | `control_level` / `control_lot` เป็นค่าตัวอย่าง | `12^QC #` → lot = `QC #`, level = `12`; ไม่ใช่ Level 1–3 | จัดกลุ่ม Westgard/LJ ตาม level ไม่ได้; lot dropdown ไม่มีความหมาย | ยืนยันรูปแบบ `<level>^<lot>` กับเครื่องจริง และตั้งค่า lot/level ใน ABL90 |
| **P0** | Summary คำนวณ SD ข้าม lot | K+ SD 0.711 แต่ละ lot มี n=1 | SD/CV/Bias/Sigma ใช้ตัดสินใจไม่ได้ | บังคับ `GROUP BY lot, level` และแสดง SD เฉพาะเมื่อ n ≥ 2 |
| **P1** | `devices_master` เป็นข้อมูลทดสอบ | `device_code = device_name = facility_location = ABL90^test01` | Dropdown สับสน; `INNER JOIN` ทำให้ข้อมูลหายถ้าเครื่องยังไม่ลงทะเบียน | ใช้ `LEFT JOIN` + ลงทะเบียนเครื่องจริง (code/ชื่อ/วอร์ด/IP) |
| **P1** | ไม่มี index บน `raw_message_id` | DDL ยืนยัน | Query ตัดซ้ำช้าลงเมื่อข้อมูลโต | เพิ่ม index หลังทำความสะอาด |
| **P1** | FK `devices_master` เป็น `ON DELETE CASCADE` | DDL | ลบเครื่อง 1 แถว = ลบประวัติ QC ทั้งหมด | เปลี่ยนเป็น `RESTRICT` |
| **P1** | ค่า `hiuser` มีสิทธิ์ `ALL PRIVILEGES ... WITH GRANT OPTION` | `SHOW GRANTS` | ความเสี่ยงด้านความปลอดภัย | สร้าง `qc_reader` แบบ SELECT อย่างเดียว |
| **P1** | Time zone | เซิร์ฟเวอร์ UTC, `sample_datetime` เป็นเวลาเครื่อง | ตัวกรอง "วันนี้" คลาด 7 ชม. | ตั้ง session `time_zone='+07:00'` หรือกรองด้วยวันที่จาก app |
| **P1** | ค่าผลผิดปกติใน lot 12 | `Glu = -2`, `Lac = -0.1`, `tHb = -0.01` พร้อม ref range ติดลบ | อาจเป็น parser เลื่อนฟิลด์ หรือเครื่องส่งค่า delta | ตรวจกับข้อความ HL7 จริง 1 ข้อความก่อนใช้งาน |
| **P2** | `comments` เป็นรหัสตัวเลข | `210`, `1228`, `89` | ผู้ใช้อ่านไม่เข้าใจ | แสดงตามจริง + เพิ่ม dictionary ภายหลัง |
| **P2** | ไม่มีสถานะ `Out` | ENUM มีแค่ Pass/Review | การ์ด "Out of control" เดิมไม่มีข้อมูล | เปลี่ยนการ์ดที่ 4 เป็น **Active devices** ตาม SQL 1.1 |

---

## 6. ทางเลือกสถาปัตยกรรม

| เกณฑ์ | A. อ่านตรงผ่าน View (แนะนำ) | B. ETL เข้า `bloodgas_qc` | C. Hybrid |
|---|---|---|---|
| ความสดของข้อมูล | สดทุกครั้ง | ตามรอบ sync | สด (list) + ตามรอบ (สถิติ) |
| งานพัฒนา | ต่ำ–กลาง | สูง | สูงสุด |
| ฟีเจอร์เดิม (Westgard, LJ, quoted) | ใช้ได้บางส่วน (ต้องมี level/target) | ใช้ได้ครบ | ผสม |
| ความเสี่ยงข้อมูลคลาดเคลื่อน | ต่ำ (อ่านต้นทาง) | กลาง (mapping/ซ้ำ) | กลาง |
| ภาระเซิร์ฟเวอร์ HIS | อ่านอย่างเดียว | อ่านเป็นรอบ | ทั้งสองแบบ |
| เหมาะกับ | **เฟสนี้: แสดงข้อมูลจริง 2 หน้า** | เมื่อได้ level/lot จริง + ต้องการ Westgard ย้อนหลัง | ระยะยาว |

**ข้อเสนอ:** เริ่มด้วย **A** เพราะตรงกับโจทย์ "ใช้ SQL ชุดนี้เป็นข้อมูลจริง" มากที่สุด ใช้ View เป็นสัญญาข้อมูล (contract) ที่นิ่ง แอปอ่านอย่างเดียว ไม่แตะ labdb และยังเก็บ users/settings/reviews ไว้ใน `bloodgas_qc` ฝั่งเครื่องนี้

---

## 7. สถาปัตยกรรมที่เสนอ

```
 ABL90 FLEX ──HL7──▶ ตัวรับ/แปลงข้อความ (มีอยู่แล้ว)
                         │ เขียน
                         ▼
       192.168.60.102 : labdb
       ├─ devices_master
       ├─ qc_transmissions
       └─ qc_results
                         │ อ่าน (SELECT)
                         ▼
       qc_report_ro (schema ใหม่, view เท่านั้น)
       ├─ v_qc_transmission   (ตัดซ้ำ)
       └─ v_qc_result         (join device + แยก lot_number)
                         │
                         │ MariaDB read-only pool (qc_reader)
                         ▼
   Fastify app (D:\api\qc-report-app -dev)
       ├─ src/services/labqc.service.js
       ├─ src/routes/qc.routes.js  (results / summary / options / detail)
       └─ bloodgas_qc (XAMPP local)
            ├─ users / sessions
            ├─ settings / lots / targets (อนาคต)
            └─ lab_qc_reviews  (accept/reject overlay)
                         │
                         ▼
                  Browser (vanilla JS + Tabulator)
```

**หลักการสำคัญ**

- แอป **ไม่เขียน** ลง `labdb` — การ review เก็บใน `bloodgas_qc.lab_qc_reviews` โดยคีย์ด้วย `qc_detail_id`
- ใช้ `LEFT JOIN devices_master` เพื่อไม่ให้ผลหายเมื่อเครื่องยังไม่ลงทะเบียน
- ตั้ง `SET time_zone = '+07:00'` ทุกครั้งที่เปิด connection ไป labdb
- ถ้า labdb ล่ม → API ตอบ `503` พร้อมข้อความไทย และหน้าเว็บแสดงสถานะ "แหล่งข้อมูลไม่พร้อม" (ไม่ใช้ข้อมูลเก่าปนเงียบ ๆ)

---

## 8. แผนดำเนินการ

| ระยะ | งาน | ไฟล์/สิ่งที่ต้องทำ | เกณฑ์ผ่าน | เวลา |
|---|---|---|---|---|
| **0. ยืนยันข้อกำหนด** | ยืนยันความหมาย lot/level, ref range (±กี่ SD), time zone, เซิร์ฟเวอร์ test/production, รหัส NTE | เอกสาร data dictionary + คำตอบผู้ใช้ | ผู้ใช้เซ็นรับทราบ | 0.5 วัน |
| **1. Read-only layer** | สร้าง schema `qc_report_ro` + 2 view + user `qc_reader` | `docs/sql/labdb-read-views.sql`, `scripts/install-labdb-views.mjs`, `scripts/provision-labdb-reader.mjs` | **เสร็จแล้ว:** view results 47; KPI 47 / 89.4% / 5 / 1; grant เป็น SELECT เท่านั้น | 0.5 วัน |
| **2. Backend** | เพิ่ม config/pool/service/routes; เปลี่ยน `/api/qc/results`, `/api/qc/summary`, `/api/qc/detail`, `/api/settings/options` ให้อ่าน labdb | `src/config/env.js`, `src/db/pool.js`, `src/services/labdb.service.js`, `src/routes/qc.routes.js`, `src/routes/settings.routes.js` | **เสร็จแล้ว:** service/filter/options/detail ผ่าน; API คืน 47 แถวและ meta ตรง SQL | 1 วัน |
| **3. Frontend** | การ์ดที่ 4 → Active devices; ตัวกรอง Level แบบ dynamic ตามข้อมูลจริง | `public/index.html`, `public/js/app.js` | **เสร็จแล้วบางส่วน:** Active devices และ Level 2/5/10/12 แสดงจาก labdb; คอลัมน์เพิ่มเติม/UAT เหลือตรวจหน้าจอ | 1 วัน |
| **4. Review overlay** | ตาราง `lab_qc_reviews`, API accept/reject/comment, สถานะที่มีผล (rejected = Out), export CSV/XLS | `database/schema.sql`, `src/routes/qc.routes.js`, `public/js/app.js` | review คงอยู่หลัง reload; KPI Out ตรงจำนวน rejected | 0.5 วัน |
| **5. ทดสอบ/UAT/deploy** | smoke test, ทดสอบช่วงว่าง/แหล่งข้อมูลล่ม, ทดสอบข้อมูล 100k แถวจำลอง, คู่มือติดตั้ง | `scripts/api-smoke.mjs` (ปรับ), README | ผ่าน checklist หัวข้อ 13 | 1 วัน |
| | | | **รวม** | **~4.5 วัน** |

> หมายเหตุ: ถ้าเลือกแนวทาง B (ETL) เพิ่มอีก ~2 วัน สำหรับ `labdb-ingest.service.js`, mapping instrument/analyte/lot และ Westgard re-evaluate

---

## 9. การแมปข้อมูล

### 9.1 ฟิลด์

| labdb | แอป (response) | หมายเหตุ |
|---|---|---|
| `qc_results.qc_detail_id` | `id` | คีย์อ้างอิงสำหรับ review |
| `qc_transmissions.sample_datetime` | `sampleDate` | wall time Asia/Bangkok |
| `operator_id` / `sample_type` | `operatorId` / `sampleType` | |
| `sensor_lot` | `stripLot` | ว่าง → `-` |
| `control_lot` / `control_level` | `controlLot` / `controlLevel` | แสดงทั้งก้อนตามจริง |
| `SUBSTRING_INDEX(control_lot,'^',-1)` | `lotNumber` | lot จริงสำหรับจับคู่ target |
| `devices_master.facility_location` | `facility` | ว่าง → `ไม่ระบุ` |
| `test_name` / `parameter_group` | `test` / `parameterGroup` | |
| `measurement_type` | `measurementType` | M/C/I |
| `result_value` / `result_text` | `result` / `resultText` | แสดง `result_text` เมื่อค่าติดลบ/ข้อความ |
| `unit` / `ref_range_text` / `ref_low` / `ref_high` | `uom` / `range` / `refLow` / `refHigh` | |
| `status` | `interpretation` | Pass/Review + overlay → Out |
| `comments` | `comments` | รหัส NTE |

### 9.2 การแมป test (12 ตัว)

| labdb `test_name` | กลุ่ม | type | analyte ในแอป | สถานะ |
|---|---|---|---|---|
| `pH(T)` | Blood Gas | C | `pH_T` | เพิ่มใหม่ |
| `pCO2(T)` | Blood Gas | C | `pCO2_T` | เพิ่มใหม่ |
| `pO2(T)` | Blood Gas | C | `pO2_T` | เพิ่มใหม่ |
| `K+` | Electrolytes | M | `K` | มีแล้ว (เปลี่ยนป้ายเป็น K+) |
| `Na+` | Electrolytes | M | `Na` | มีแล้ว |
| `Ca++` | Electrolytes | M | `iCa` | มีแล้ว |
| `Cl-` | Electrolytes | M | `Cl` | มีแล้ว |
| `Glu` | Metabolites | M | `Glu` | มีแล้ว |
| `Lac` | Metabolites | M | `Lac` | มีแล้ว |
| `tHb` | Oximetry | M | `tHb` | เพิ่มใหม่ |
| `sO2` | Oximetry | M | `sO2` | เพิ่มใหม่ |
| `T` | Input | I | — | **ตัดออกจากสถิติ** (แสดงได้ถ้าเปิดตัวเลือก) |

`Hct` มีใน master เดิมแต่ยังไม่มีข้อมูลจากเครื่องนี้ — คงไว้ไม่ต้องลบ

### 9.3 กติกา Lot / Level

- รูปแบบที่ออกแบบไว้: `control_lot = "<level>^<lot>"` และ `control_level = "<level>"`
- ข้อมูลทดสอบปัจจุบัน: `12^QC #` → level `12`, lot `QC #` (ค่าตัวอย่าง ยังไม่ใช่ของจริง)
- แอปต้อง **ไม่ hardcode Level 1–3** อีกต่อไป ให้ใช้ค่าที่ได้จาก `control_level` (string) และแสดง lot จาก `lot_number`

---

## 10. SQL ที่เสนอ

ไฟล์เต็ม: [`docs/sql/labdb-read-views.sql`](sql/labdb-read-views.sql)

- `v_qc_transmission` — ตัดข้อมูลซ้ำด้วย `MAX(qc_trans_id)` ต่อ `raw_message_id`
- `v_qc_result` — join device, แยก `lot_number`, พร้อมฟิลด์ครบสำหรับหน้า Results/Summary
- KPI / list / summary / dropdown / detail — ปรับจาก SQL เดิมโดยเพิ่มการตัดซ้ำและ `GROUP BY lot, level`

ผลที่คาดหวังหลังใช้ View: KPI = 47 / 89.4% / 5 / 1 และ Summary มี 1 แถวต่อ test × lot (n=1 → SD แสดง `—`)

---

## 11. ความปลอดภัย

- ใช้บัญชี **`qc_reader` แบบ SELECT เท่านั้น** บน `qc_report_ro` — ไม่ใช้ `hiuser` (ALL PRIVILEGES + GRANT OPTION) ในแอป
- รหัสผ่านเก็บใน `.env` (มี `LABDB_PASSWORD` แล้ว) และเพิ่ม `.gitignore` กัน `.env`/log หลุด
- ไม่มีการเขียน/ลบ/แก้ schema บน labdb จากแอป
- บันทึก audit การ review ใน `lab_qc_reviews` (ผู้ใช้ + เวลา)
- แนะนำเปลี่ยนรหัส `hiuser` หลังติดตั้งเสร็จ เนื่องจากถูกใช้ในเอกสาร/แชท

---

## 12. ความเสี่ยงและคำถามที่ต้องยืนยัน

| # | คำถาม | ค่าเริ่มต้นที่เสนอ |
|---|---|---|
| 1 | `192.168.60.102` เป็น test หรือ production? ขออนุญาตสร้าง schema `qc_report_ro` + user `qc_reader` ได้หรือไม่ | ถือเป็น test; สร้างเฉพาะ view/user ไม่แตะตาราง |
| 2 | `control_lot` รูปแบบ `<level>^<lot>` ถูกต้องหรือไม่ และ Lot จริงของ ABL90 หน้าตาแบบใด | ใช้ `SUBSTRING_INDEX(...,'^',-1)` เป็น lot |
| 3 | `ref_low`/`ref_high` คือ mean ±2SD หรือ ±3SD | **ยังไม่คำนวณ Z** จนกว่าจะยืนยัน (เฟสนี้แสดงช่วงเฉย ๆ) |
| 4 | `sample_datetime` เป็นเวลาไทยหรือ UTC | ถือเป็นเวลาไทย (ตาม MSH-7) และตั้ง session `+07:00` |
| 5 | ค่า `Glu -2`, `Lac -0.1`, `tHb -0.01` คืออะไร | ตรวจ HL7 1 ข้อความก่อนใช้งาน |
| 6 | ใครแก้ตัวรับ HL7 เพื่อหยุดข้อมูลซ้ำ | แอปใช้ View ตัดซ้ำไปก่อน |
| 7 | เก็บ `bloodgas_qc` ไว้ที่ XAMPP เครื่องนี้ หรือย้ายไปเซิร์ฟเวอร์เดียวกัน | คงไว้ที่เครื่องนี้ (ต้องสตาร์ท XAMPP ก่อนรันแอป) |

---

## 13. Checklist ก่อนใช้งานจริง

- [ ] View ทั้ง 2 ตัวสร้างสำเร็จ และ `SELECT COUNT(*)` ได้ 47
- [ ] `qc_reader` เชื่อมได้และเขียนไม่ได้ (ทดสอบ `INSERT` ต้องถูกปฏิเสธ)
- [ ] `/api/qc/results` คืน 47 แถว และ meta ตรงกับ SQL ตรวจมือ
- [ ] `/api/qc/summary` แยก lot/level และแสดง `—` เมื่อ n < 2
- [ ] ตัวกรองทุกตัว (Facility, Device, Lot, Level, Test, Status, วันที่) ทำงานร่วมกัน
- [ ] การ์ดที่ 4 แสดง Active devices
- [ ] Review accept/reject/comment คงอยู่หลัง reload และนับ Out ถูกต้อง
- [ ] labdb ล่ม → หน้าเว็บแจ้งเตือน ไม่ค้าง ไม่ใช้ข้อมูลเก่าปนเงียบ ๆ
- [ ] Export CSV/XLS มีคอลัมน์ครบตามภาพอ้างอิง
- [ ] ไม่มีรหัสผ่านในซอร์สโค้ด/เอกสาร (มีเฉพาะ `.env`)

---

## 14. ภาคผนวก — สคริปต์สำรวจ (รันซ้ำได้)

| ไฟล์ | ใช้ทำอะไร |
|---|---|
| `scripts/labdb.config.mjs` | อ่านค่า `LABDB_*` จาก `.env` |
| `scripts/survey-real-db.mjs` | ตรวจเวอร์ชัน ฐานข้อมูล โครงสร้าง/ดัชนี/ตัวอย่างข้อมูล |
| `scripts/profile-real-db.mjs` | รัน SQL ทั้ง 5 ชุด + ตรวจคุณภาพข้อมูล |
| `scripts/inspect-hi-tables.mjs` | ดูตาราง HI (`lab`, `labresult`, `lbbk`) และ trigger/event |
| `scripts/dump-transmissions.mjs` | ดูรายละเอียดรายรอบ และ profile ต่อ test |
| `scripts/validate-sql.mjs` | เปรียบเทียบ KPI/SD ก่อน–หลังตัดซ้ำ |
| `scripts/check-ddl.mjs` | ดู DDL, FK, users |

รัน: `node scripts/<ชื่อไฟล์>.mjs` (ต้องมี `LABDB_PASSWORD` ใน `.env`)

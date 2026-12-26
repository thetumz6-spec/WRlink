# WR Link — Clinical QC System (v1.2)

ระบบติดตามและรายงานผลการควบคุมคุณภาพห้องปฏิบัติการ (QC) ตามมาตรฐานสากล **CLSI C24 / Westgard Multi-Rule / CLIA 2024 / ISO 15189**
Fastify 5 + MariaDB (`mariadb` driver) — Frontend Vanilla JS + Tabulator + Multi-Level Levey-Jennings / Youden Plot

## ติดตั้งและ Deploy ด้วย Docker (สำหรับเซิร์ฟเวอร์อื่น)

### 1) Clone โปรเจกต์จาก GitHub
```bash
git clone https://github.com/thetumz6-spec/WRlink.git
cd WRlink
```

### 2) ตั้งค่าไฟล์ `.env`
```bash
cp .env.example .env
# แก้ไขค่า DB_HOST, DB_USER, DB_PASSWORD, LABDB_*, HI_DB_* ให้ตรงกับเซิร์ฟเวอร์ปลายทาง
```

### 3) Build และรันด้วย Docker Compose
```bash
docker compose up -d --build
```

ตรวจสอบสถานะและการทำงาน:
```bash
docker compose ps
docker compose logs -f wr-link
curl http://127.0.0.1:3003/api/health
curl http://127.0.0.1:3003/api/app-info
```

### 4) อัปเดตเวอร์ชันใหม่ในอนาคต
```bash
git pull origin main
docker compose up -d --build
```

> **หมายเหตุ (Linux / Windows Host DB):** หาก MariaDB รันอยู่บนเครื่องเดียวกับ Docker สามารถตั้ง `DB_HOST=host.docker.internal` ใน `.env` ได้ทันที (ตั้งค่า `extra_hosts` ไว้ใน `docker-compose.yml` แล้ว)

---

## ความสามารถหลัก

- **QC Results / Summary จากฐานข้อมูลจริง** — ไม่ใช่ mock data แล้ว
- **Westgard multirule QC 6 rules** (1-2s warning, 1-3s, 2-2s, R-4s, 4-1s, 10x) — เปิด/ปิดรายข้อได้ต่อ test ตามแนว CLSI C24
- **TEa (Allowable Total Error)** — ค่าเริ่มต้นจาก CLIA 2024 (ตัวที่ CLIA ไม่ระบุ เช่น Lactate/iCa ใช้ Ricos 2020 + ระบุหมายเหตุ) แก้ไขเองได้ทุกตัว
- **Quoted vs Calculated Mean/SD/CV + Bias% + Sigma metric** ต่อ lot/level/test
- **Levey-Jennings chart** เส้น mean ±1/2/3 SD จากค่าเป้าหมาย + จุด out-of-control สีแดงพร้อมป้าย rule
- **การตั้งค่าน้ำยาควบคุม (Control material) + Lot** — วันหมดอายุ (เตือนแดง/เหลือง), ค่าเป้าหมาย (quoted mean/SD) ต่อ lot × level (1-3) × test
- **รับข้อมูลจริงจาก MariaDB ต้นทาง** ที่คอลัมน์คล้าย `hi.labresult` (ln, labcode, lab_name, labresult, unit, normal, …) + column mapping แก้ได้ผ่านหน้าเว็บ เพื่อรองรับ field เพิ่มเติมจากเครื่อง blood gas ในอนาคต
- **Review workflow** — accept/reject + comment ต่อจุด บันทึกผู้ตรวจ (การตัดสินของมนุษย์ไม่ถูกเขียนทับโดย auto-eval)
- **ผู้ใช้ + บทบาท** admin / qc_manager / operator / viewer (bcrypt + session token)
- Export CSV/XLS รายงาน + PDF ผ่าน print ในหน้า detail

## โครงสร้าง

```
database/schema.sql       — ตารางทั้งหมด + seed master data (INSERT IGNORE = ไม่ทับข้อมูลที่แก้แล้ว)
scripts/init-db.js        — สร้าง DB หลัก bloodgas_qc + seed users (bcrypt)
scripts/init-source-db.js — สร้าง DB จำลองต้นทาง bg_source_sim.lab_result (โครงสร้างแบบ hi.labresult
                            + field เครื่อง BG) พร้อมข้อมูล 45 วันที่ฝังจุดผิด Westgard ทุก rule
scripts/api-smoke.mjs     — ทดสอบ API ครบชุด (login/sync/detail/review/สิทธิ์)
src/db/pool.js            — pool หลัก + pool ชั่วคราวสำหรับ source DB ภายนอก
src/services/             — westgard.service.js (engine), stats.service.js (mean/SD/CV/bias/sigma),
                            ingest.service.js (sync + ประเมิน Westgard ท้าย batch), clia2024.js (ค่า TEa default)
src/routes/               — auth.routes.js, qc.routes.js, settings.routes.js
public/                   — index.html + js/app.js (QC views) + js/settings.js (หน้าตั้งค่า)
```

## เริ่มใช้งาน

```bash
npm install
copy .env.example .env    # แก้ DB_USER/DB_PASSWORD ตามเครื่อง
npm run db:init           # สร้าง bloodgas_qc + seed (analytes 10 ตัว, TEa CLIA 2024, lot/target, users)
npm run source:init       # สร้าง DB จำลองต้นทาง bg_source_sim (45 วัน, 2 เครื่อง, 3 levels)
npm run dev               # http://127.0.0.1:3003
```

หลังเข้าระบบ ไปที่ **แหล่งข้อมูล (HI Lab)** → กด **ซิงค์ตอนนี้** เพื่อดึงผลจากต้นทางเข้า `qc_results`
(ซิงค์ซ้ำไม่ซ้ำข้อมูล — dedupe ด้วย source_ref)

## บัญชีทดลอง

| บัญชี | รหัสผ่าน | บทบาท |
|---|---|---|
| admin | admin123 | Administrator (ทุกอย่าง) |
| qc | qc123 | QC Manager (แก้ค่า/ซิงค์/ตรวจสอบ) |
| viewer | view123 | Viewer (ดูอย่างเดียว) |

## เชื่อมข้อมูลจริงในอนาคต

ตั้งค่าได้ในหน้า **Settings → แหล่งข้อมูล**: host/port/database/user/password/ตาราง
และ **Column mapping (JSON)** — key = ฟิลด์ปลายทาง (`result_value`, `sample_date`, `instrument_code`,
`control_lot`, `level`, …), value = ชื่อคอลัมน์จริงในตารางต้นทาง (เช่น `labresult`, `vstdttm`)
การจับคู่ test ใช้ `analytes.source_code` กับคอลัมน์ `labcode` ฝั่งต้นทาง; lot จับคู่ด้วยเลข lot;
เครื่องใหม่ที่ยังไม่มีในระบบจะถูกสร้างอัตโนมัติ

### Live QC source: labdb

เมื่อตั้ง `QC_DATA_SOURCE=labdb` แอปจะอ่านหน้า QC Results, QC Summary, QC Detail และตัวเลือก filter จาก
`qc_report_ro.v_qc_result` บนฐานข้อมูล `labdb` โดยตรงผ่านบัญชี `LABDB_USER`/`LABDB_PASSWORD`.
โหมดนี้เป็น read-only ต่อฐานข้อมูลต้นทาง; ระบบผู้ใช้และการตั้งค่าภายในแอปยังใช้ `bloodgas_qc` เดิม.
ติดตั้ง view ด้วย `node scripts/install-labdb-views.mjs` หลังยืนยันสิทธิ์บนเซิร์ฟเวอร์แล้ว

## API

- `GET /api/health`
- `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me`
- `GET /api/qc/results?instrument=&lot=&facility=&test=&level=&status=&from=&to=` (meta: total/pass/review/out/passRate)
- `GET /api/qc/summary?from=&to=&instrument=&lot=&level=` (quoted vs calculated + bias/sigma)
- `GET /api/qc/detail?instrument=&test=&lotId=&level=&from=&to=` (series + limits ±1-3SD + Westgard flags)
- `POST /api/qc/review` `{id, evalStatus, comment}` · `POST /api/qc/reeval`
- `GET|POST|PUT /api/settings/...` — instruments, analytes (+TEa/Westgard), materials, lots (+targets), users, sources (+test/sync/logs), kv

ทุก endpoint ยกเว้น `/api/health` และ `/api/auth/login` ต้องส่ง `Authorization: Bearer <token>`

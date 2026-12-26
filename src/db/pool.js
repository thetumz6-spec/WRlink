import mariadb from 'mariadb';
import { getConfig } from '../config/env.js';

const config = getConfig();

let pool = null;
let labdbPool = null;

/** Pool หลักของแอป (bloodgas_qc) — สร้างครั้งเดียวแล้วใช้ร่วมกันทั้งแอป */
export function getPool() {
  if (!pool) {
    pool = mariadb.createPool({
      ...config.db,
      connectionLimit: 10,
      dateStrings: true,
      decimalNumbers: true
    });
  }
  return pool;
}

/** Pool ชั่วคราวสำหรับ source DB ภายนอก (เช่น HI MariaDB 10.1) — เรียก .end() เมื่อใช้เสร็จ
 * รับทั้ง snake_case (แถวจากตาราง ingest_sources) และ camelCase */
export function createExternalPool(source, { limit = 2, database = true } = {}) {
  const dbHost = source.dbHost ?? source.db_host;
  const dbPort = source.dbPort ?? source.db_port;
  const dbName = source.dbName ?? source.db_name;
  const dbUser = source.dbUser ?? source.db_user;
  const dbPassword = source.dbPassword ?? source.db_password;
  return mariadb.createPool({
    host: dbHost,
    port: Number(dbPort || 3306),
    user: dbUser,
    password: dbPassword || '',
    ...(database && dbName ? { database: dbName } : {}),
    connectionLimit: limit,
    connectTimeout: 10000,
    dateStrings: true
  });
}

/** Pool อ่านข้อมูล QC จริงจาก labdb ผ่าน schema/view qc_report_ro */
export function getLabdbPool() {
  if (!labdbPool) {
    if (!config.labdb.user || !config.labdb.password) throw new Error('ยังไม่ได้ตั้งค่า LABDB_USER/LABDB_PASSWORD');
    labdbPool = mariadb.createPool({
      ...config.labdb,
      // qc_reader ได้ SELECT เฉพาะบน qc_report_ro; ไม่ต้องมีสิทธิ์ USE labdb
      ...(config.labdb.user === 'qc_reader' ? { database: undefined } : {}),
      connectionLimit: 5,
      dateStrings: true,
      decimalNumbers: true,
      bigIntAsNumber: true
    });
  }
  return labdbPool;
}

/** ปิด connection pools ทั้งหมดเมื่อปิดเซิร์ฟเวอร์ */
export async function closePools() {
  const tasks = [];
  if (pool) { const p = pool; pool = null; tasks.push(p.end().catch(() => {})); }
  if (labdbPool) { const p = labdbPool; labdbPool = null; tasks.push(p.end().catch(() => {})); }
  await Promise.all(tasks);
}

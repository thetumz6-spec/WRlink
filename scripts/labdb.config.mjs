// Shared read-only connection settings for the real HI QC database (labdb)
// ค่าเชื่อมต่ออ่านจาก .env (LABDB_*) — ห้าม hardcode รหัสผ่านในสคริปต์
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '.env') });

export function labdbConfig(extra = {}) {
  const password = process.env.LABDB_PASSWORD || process.env.REAL_DB_PASSWORD || '';
  if (!password) throw new Error('ยังไม่ได้ตั้งค่า LABDB_PASSWORD ใน .env');
  return {
    host: process.env.LABDB_HOST || '192.168.60.102',
    port: Number(process.env.LABDB_PORT || 3306),
    user: process.env.LABDB_USER || 'hiuser',
    password,
    database: process.env.LABDB_NAME || 'labdb',
    dateStrings: true,
    decimalNumbers: true,
    connectTimeout: 10000,
    ...extra
  };
}

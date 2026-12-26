// อ่านชื่อโรงพยาบาลจาก hi.setup (รองรับชื่อคอลัมน์มาตรฐานของ HI หลายเวอร์ชัน)
// หากไม่มี schema/ตาราง hi.setup ในเซิร์ฟเวอร์ปัจจุบัน จะ fallback ไปใช้ค่า org_name จาก bloodgas_qc.settings
import mariadb from 'mariadb';
import { getConfig } from '../config/env.js';
import { getPool } from '../db/pool.js';

const CACHE_TTL_MS = 5 * 60 * 1000;
const IDENT_RE = /^[A-Za-z0-9_]+$/;

// ลำดับความสำคัญของชื่อคอลัมน์ชื่อ รพ. และรหัส รพ. ในตาราง hi.setup
const NAME_COL_CANDIDATES = [
  'hi_hsp_nm', 'hname', 'hospname', 'hosp_name', 'hospital_name', 'hospital',
  'off_name', 'offname', 'hosname', 'org_name', 'name', 'thainame'
];
const CODE_COL_CANDIDATES = [
  'hcode', 'hi_hsp_cd', 'hospcode', 'hosp_code', 'off_id', 'hoscode', 'code'
];
const PROVINCE_COL_CANDIDATES = ['hi_chw_nm', 'chw_nm', 'province'];

function formatHospitalName(raw) {
  const name = String(raw || '').trim();
  if (!name) return '';
  if (/^(โรงพยาบาล|รพ\.?|Hospital)/i.test(name)) return name;
  return `โรงพยาบาล${name}`;
}

let cachedInfo = null;
let cachedAt = 0;

function validIdent(value, fallback) {
  const s = String(value || '').trim();
  return IDENT_RE.test(s) ? s : fallback;
}

async function queryHiSetup(config) {
  const hi = config.hiDb;
  const schema = validIdent(hi.database, 'hi');
  const table = validIdent(hi.table, 'setup');
  const explicitNameCol = hi.nameColumn && IDENT_RE.test(hi.nameColumn) ? hi.nameColumn : null;

  const useSameHost = hi.host === config.db.host
    && hi.port === config.db.port
    && hi.user === config.db.user
    && hi.password === config.db.password;

  let externalConn = null;
  const runQuery = async (sql, params = []) => {
    if (useSameHost) return getPool().query(sql, params);
    if (!externalConn) {
      externalConn = await mariadb.createConnection({
        host: hi.host,
        port: hi.port,
        user: hi.user,
        password: hi.password,
        connectTimeout: 4000,
        dateStrings: true
      });
    }
    return externalConn.query(sql, params);
  };

  try {
    const cols = await runQuery(
      `SELECT COLUMN_NAME
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
       ORDER BY ORDINAL_POSITION`,
      [schema, table]
    );
    if (!cols.length) return null;

    const colMap = new Map(cols.map((c) => [String(c.COLUMN_NAME).toLowerCase(), String(c.COLUMN_NAME)]));
    const nameCol = (explicitNameCol && colMap.get(explicitNameCol.toLowerCase()))
      || NAME_COL_CANDIDATES.map((c) => colMap.get(c)).find(Boolean)
      || cols.map((c) => String(c.COLUMN_NAME)).find((c) => /name|hosp/i.test(c));

    if (!nameCol) return null;

    const codeCol = CODE_COL_CANDIDATES.map((c) => colMap.get(c)).find(Boolean) || null;
    const provCol = PROVINCE_COL_CANDIDATES.map((c) => colMap.get(c)).find(Boolean) || null;
    const parts = [`\`${nameCol}\` AS hospital_name`];
    if (codeCol) parts.push(`\`${codeCol}\` AS hospital_code`);
    if (provCol) parts.push(`\`${provCol}\` AS province_name`);
    const rows = await runQuery(`SELECT ${parts.join(', ')} FROM \`${schema}\`.\`${table}\` LIMIT 1`);
    const row = rows[0];
    if (!row || !row.hospital_name || !String(row.hospital_name).trim()) return null;

    return {
      hospitalName: formatHospitalName(row.hospital_name),
      hospitalRawName: String(row.hospital_name).trim(),
      hospitalCode: row.hospital_code ? String(row.hospital_code).trim() : null,
      province: row.province_name ? String(row.province_name).trim() : null,
      source: `${schema}.${table}`,
      column: nameCol
    };
  } catch {
    return null;
  } finally {
    if (externalConn) await externalConn.end().catch(() => {});
  }
}

async function queryFallbackSettings() {
  try {
    const rows = await getPool().query(
      "SELECT skey, svalue FROM settings WHERE skey IN ('org_name', 'org_short')"
    );
    const map = Object.fromEntries(rows.map((r) => [r.skey, r.svalue]));
    return {
      hospitalName: String(map.org_name || '').trim() || 'WR Link Laboratory',
      hospitalCode: String(map.org_short || '').trim() || null,
      source: 'settings',
      column: 'org_name'
    };
  } catch {
    return {
      hospitalName: 'WR Link Laboratory',
      hospitalCode: null,
      source: 'default',
      column: null
    };
  }
}

export async function getHospitalInfo({ forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && cachedInfo && now - cachedAt < CACHE_TTL_MS) {
    return cachedInfo;
  }
  const config = getConfig();
  const hiInfo = await queryHiSetup(config);
  const info = hiInfo || await queryFallbackSettings();
  cachedInfo = {
    appName: 'WR Link',
    ...info
  };
  cachedAt = now;
  return cachedInfo;
}

export function clearHospitalInfoCache() {
  cachedInfo = null;
  cachedAt = 0;
}
